#!/usr/bin/env python3
"""
Audio-Reactive Geometric Music Visualizer (v5)
==============================================
複数の参考動画のフレーム単位解析に基づき、以下を再現するPythonビジュアライザー生成スクリプト:
  1. 画像の色調に合わせた自動カラーテーマ（外枠・HUD・スペクトラム・暗色三角）
  2. 左上・右下コーナーオブジェクトの「プロシージャル多形状バリエーション（Z/S階段・L字・逆L字・ステップT字・3ブロック構成等）」
     ＋アンカー基準の独立膨張・収縮（実行ごとにランダム生成、--seed指定で再現可能）
  3. 3列の縦バーの「固定ギャップ帯をまたいだその場での伸縮・収縮運動」（ベルトコンベアのように流れず往復伸縮）
  4. 主役を残しつつ空や水面などに大胆に入るエリア単位のブロック・ピクセレーション
  5. セクション連動フェードによるなめらかなRGB色収差・ソフトブラー（スライスグリッチなし）
  6. 黒縁なしの64バンド対称スペクトラムバー

必要環境:
  - Python 3.9+
  - pip install numpy opencv-python pillow
  - ffmpeg (PATHが通っていること)

使用例:
  python music_visualizer.py -i cover.png -a song.mp3 -o output.mp4
  python music_visualizer.py -i cover.jpg -a source_video.mp4 -o output.mp4 --size 720 --seed 12
  python music_visualizer.py -i cover.jpg -a song.mp4 -o preview.mp4 --duration 60 --crop-x 0.08
"""

from __future__ import annotations

import argparse
import colorsys
import json
import math
import os
import secrets
import shutil
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from typing import List, Optional, Tuple

try:
    import cv2  # type: ignore
except ImportError:
    cv2 = None  # type: ignore
import numpy as np
from PIL import Image, ImageDraw, ImageOps


def ensure_cv2() -> None:
    """OpenCV (cv2) が利用可能か確認し、無ければ VisualizerError を送出する。"""
    if cv2 is None:
        raise VisualizerError(
            "E_CV2_NOT_FOUND",
            "画像処理ライブラリ(cv2)が見つかりません。アプリを再インストールしてください。",
        )


# =============================================================================
# Errors & Progress
# =============================================================================

class VisualizerError(RuntimeError):
    """IPC 側へエラーコード付きで返すための例外。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class ProgressReporter:
    """人間向けログと NDJSON 進捗を切り替えて出力する。"""

    def __init__(self, json_mode: bool, quiet: bool = False) -> None:
        self.json_mode = json_mode
        self.quiet = quiet
        self.last_emit = 0.0
        self.last_percent = -1

    def _emit(self, payload: dict) -> None:
        if self.json_mode:
            print(json.dumps(payload, ensure_ascii=False), flush=True)

    def log(self, message: str) -> None:
        if self.quiet:
            return
        if self.json_mode:
            print(message, file=sys.stderr, flush=True)
        else:
            print(message, flush=True)

    def phase(self, phase: str, message: str = "") -> None:
        self._emit({"type": "phase", "phase": phase, "message": message})
        if message:
            self.log(message)

    def progress(self, phase: str, current: int, total: int, force: bool = False) -> None:
        if total <= 0:
            return
        percent = min(100.0, max(0.0, current * 100.0 / total))
        now = time.monotonic()
        if not force:
            if int(percent) == self.last_percent and (now - self.last_emit) < 0.25 and percent < 100.0:
                return
        self.last_emit = now
        self.last_percent = int(percent)
        if not self.json_mode and not self.quiet:
            print(
                f"\r      進捗: {current}/{total} ({percent:5.1f}%)",
                end="" if current < total else "\n",
                flush=True,
            )
        self._emit(
            {
                "type": "progress",
                "phase": phase,
                "current": int(current),
                "total": int(total),
                "percent": round(percent, 2),
            }
        )

    def done(self, output: str, seed: int) -> None:
        self._emit({"type": "done", "output": output, "seed": seed})

    def error(self, code: str, message: str) -> None:
        self._emit({"type": "error", "code": code, "message": message})


def resolve_ffmpeg(explicit: Optional[str] = None) -> str:
    """ffmpeg の実行パスを解決する（明示指定 → imageio-ffmpeg → PATH）。"""
    if explicit:
        if os.path.isfile(explicit):
            return explicit
        raise VisualizerError(
            "E_FFMPEG_NOT_FOUND",
            f"指定されたffmpegが見つかりません: {explicit}",
        )
    try:
        import imageio_ffmpeg  # type: ignore

        path = imageio_ffmpeg.get_ffmpeg_exe()
        if path and os.path.isfile(path):
            return path
    except Exception:
        pass
    path = shutil.which("ffmpeg")
    if path:
        return path
    raise VisualizerError(
        "E_FFMPEG_NOT_FOUND",
        "ffmpegが見つかりません。アプリを再インストールするか、設定からパスを指定してください。",
    )


# =============================================================================
# Audio Analysis
# =============================================================================

@dataclass
class AudioFeatures:
    """フレームごとの音響特徴量"""
    spectrum: np.ndarray      # (n_frames, 64) 0..1 正規化スペクトラム
    bass: np.ndarray          # (n_frames,) 低域エネルギー 0..1
    mid: np.ndarray           # (n_frames,) 中域エネルギー 0..1
    high: np.ndarray          # (n_frames,) 高域エネルギー 0..1
    rms: np.ndarray           # (n_frames,) 全体エネルギー 0..1
    kick: np.ndarray          # (n_frames,) キック／ビート直結のキレのあるエンベロープ 0..1
    section: np.ndarray       # (n_frames,) セクション連動の滑らかなフェード係数 0..1
    duration: float
    n_frames: int


def extract_pcm_audio(
    media_path: str,
    sample_rate: int = 48000,
    start_sec: float = 0.0,
    duration_sec: Optional[float] = None,
    ffmpeg_path: Optional[str] = None,
) -> np.ndarray:
    """ffmpegを使って音声または動画ファイルからモノラルfloat32 PCMを抽出する。"""
    ffmpeg = ffmpeg_path or resolve_ffmpeg()
    cmd = [ffmpeg, "-v", "error"]
    if start_sec > 0:
        cmd += ["-ss", f"{start_sec:.3f}"]
    cmd += ["-i", media_path]
    if duration_sec is not None and duration_sec > 0:
        cmd += ["-t", f"{duration_sec:.3f}"]
    cmd += [
        "-vn",
        "-ac", "1",
        "-ar", str(sample_rate),
        "-f", "f32le",
        "pipe:1",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace")
        raise VisualizerError(
            "E_AUDIO_EXTRACT",
            f"ffmpegによる音声抽出に失敗しました:\n{err}",
        )
    audio = np.frombuffer(proc.stdout, dtype=np.float32)
    if audio.size == 0:
        raise VisualizerError(
            "E_AUDIO_EXTRACT",
            "入力ファイルから音声データを取得できませんでした。",
        )
    return audio


def _scale_alpha(alpha_24: float, fps: float) -> float:
    """24fps 基準の平滑化係数を指定 fps 向けに同じ物理時定数へ換算する。"""
    a = float(np.clip(alpha_24, 0.0, 1.0))
    if a >= 1.0 or a <= 0.0 or fps <= 0.0:
        return a
    return float(1.0 - (1.0 - a) ** (24.0 / fps))


def smooth_envelope(x: np.ndarray, attack: float = 0.60, release: float = 0.25) -> np.ndarray:
    """立ち上がりが速く、減衰が滑らかなエンベロープスムージング。"""
    out = np.zeros_like(x, dtype=np.float32)
    cur = np.zeros(x.shape[1:], dtype=np.float32)
    for i in range(len(x)):
        val = x[i]
        alpha = np.where(val > cur, attack, release)
        cur = cur + alpha * (val - cur)
        out[i] = cur
    return out


def analyze_audio(
    media_path: str,
    fps: float = 24.0,
    n_bars: int = 64,
    start_sec: float = 0.0,
    duration_sec: Optional[float] = None,
    sample_rate: int = 48000,
    ffmpeg_path: Optional[str] = None,
) -> AudioFeatures:
    """音声を解析し、64バンドのスペクトラムおよびビート直結エンベロープを算出する。"""
    audio = extract_pcm_audio(
        media_path,
        sample_rate,
        start_sec,
        duration_sec,
        ffmpeg_path=ffmpeg_path,
    )
    duration = len(audio) / float(sample_rate)
    n_frames = max(1, int(math.floor(duration * fps)))

    fft_size = 4096
    window = np.hanning(fft_size).astype(np.float32)
    freqs = np.fft.rfftfreq(fft_size, d=1.0 / sample_rate)

    band_edges = np.geomspace(35.0, 13500.0, n_bars + 1)
    band_bins = []
    for b in range(n_bars):
        lo = int(np.searchsorted(freqs, band_edges[b], side="left"))
        hi = int(np.searchsorted(freqs, band_edges[b + 1], side="right"))
        hi = max(hi, lo + 1)
        band_bins.append((lo, min(hi, len(freqs))))

    bass_lo, bass_hi = int(np.searchsorted(freqs, 35.0)), int(np.searchsorted(freqs, 150.0))
    mid_lo, mid_hi = int(np.searchsorted(freqs, 250.0)), int(np.searchsorted(freqs, 2600.0))
    high_lo, high_hi = int(np.searchsorted(freqs, 3500.0)), int(np.searchsorted(freqs, 12000.0))

    raw_spec = np.zeros((n_frames, n_bars), dtype=np.float32)
    raw_bass = np.zeros(n_frames, dtype=np.float32)
    raw_mid = np.zeros(n_frames, dtype=np.float32)
    raw_high = np.zeros(n_frames, dtype=np.float32)
    raw_rms = np.zeros(n_frames, dtype=np.float32)

    hop = sample_rate / fps
    padded = np.pad(audio, (fft_size // 2, fft_size // 2), mode="constant")

    for i in range(n_frames):
        # 窓右端が次フレームへ食い込んで音が鳴る前にフライングするのを防ぐため i * hop を中心にする
        center = int(round(i * hop)) + fft_size // 2
        seg = padded[center - fft_size // 2 : center + fft_size // 2]
        if len(seg) < fft_size:
            seg = np.pad(seg, (0, fft_size - len(seg)))
        raw_rms[i] = float(np.sqrt(np.mean(seg * seg) + 1e-12))

        mag = np.abs(np.fft.rfft(seg * window)) / (fft_size * 0.25)
        for b, (lo, hi) in enumerate(band_bins):
            raw_spec[i, b] = float(np.sqrt(np.mean(mag[lo:hi] ** 2) + 1e-12))
        raw_bass[i] = float(np.sqrt(np.mean(mag[bass_lo:bass_hi] ** 2) + 1e-12))
        raw_mid[i] = float(np.sqrt(np.mean(mag[mid_lo:mid_hi] ** 2) + 1e-12))
        raw_high[i] = float(np.sqrt(np.mean(mag[high_lo:high_hi] ** 2) + 1e-12))

    band_centers = np.sqrt(band_edges[:-1] * band_edges[1:])
    pink_eq = (band_centers / 220.0) ** 0.52
    spec_eq = raw_spec * pink_eq.astype(np.float32)

    spec_db = np.log1p(spec_eq * 24.0)
    p99 = float(np.percentile(spec_db, 99.0)) + 1e-6
    spec_norm = np.clip(spec_db / p99, 0.0, 1.0) ** 0.82

    kernel = np.array([0.10, 0.80, 0.10], dtype=np.float32)
    for i in range(n_frames):
        spec_norm[i] = np.convolve(spec_norm[i], kernel, mode="same")

    spec_smooth = smooth_envelope(
        spec_norm,
        attack=_scale_alpha(0.96, fps),
        release=_scale_alpha(0.30, fps),
    )

    def norm_energy(arr: np.ndarray, abs_ref: float, low_pct: float = 8.0, high_pct: float = 97.5) -> np.ndarray:
        p_lo = float(np.percentile(arr, low_pct))
        p_hi = float(np.percentile(arr, high_pct))
        rel = np.clip((arr - p_lo) / max(p_hi - p_lo, 1e-6), 0.0, 1.0)
        abs_n = np.clip(arr / max(abs_ref, 1e-6), 0.0, 1.0)
        return np.clip(rel * 0.60 + abs_n * 0.40, 0.0, 1.0)

    bass_n = norm_energy(raw_bass, abs_ref=0.055)
    mid_n = norm_energy(raw_mid, abs_ref=0.032)
    high_n = norm_energy(raw_high, abs_ref=0.014)
    rms_n = norm_energy(raw_rms, abs_ref=0.24)

    bass = smooth_envelope(
        bass_n,
        attack=_scale_alpha(0.95, fps),
        release=_scale_alpha(0.28, fps),
    )
    mid = smooth_envelope(
        mid_n,
        attack=_scale_alpha(0.92, fps),
        release=_scale_alpha(0.26, fps),
    )
    high = smooth_envelope(
        high_n,
        attack=_scale_alpha(0.92, fps),
        release=_scale_alpha(0.28, fps),
    )
    rms = smooth_envelope(
        rms_n,
        attack=_scale_alpha(0.85, fps),
        release=_scale_alpha(0.20, fps),
    )

    # スムージング前の生エネルギーから FPS 非依存の時間幅で立ち上がりを検出し、遅れを防ぐ
    step = max(1, int(round(fps / 24.0)))
    if n_frames > step:
        bass_prev = np.concatenate([np.repeat(bass_n[0], step), bass_n[:-step]])
        rms_prev = np.concatenate([np.repeat(rms_n[0], step), rms_n[:-step]])
    else:
        bass_prev = np.full_like(bass_n, bass_n[0])
        rms_prev = np.full_like(rms_n, rms_n[0])
    bass_flux = np.maximum(0.0, bass_n - bass_prev)
    rms_flux = np.maximum(0.0, rms_n - rms_prev)
    transient = bass_flux * 2.2 + rms_flux * 1.2
    t_hi = float(np.percentile(transient, 98.0)) + 1e-6
    transient_n = np.clip(transient / t_hi, 0.0, 1.0)

    win = max(1, min(n_frames, max(5, int(round(fps * 0.5)))))
    local_base = np.convolve(bass_n, np.ones(win, dtype=np.float32) / win, mode="same")
    bass_peak = np.clip((bass_n - local_base * 0.72) * 2.4, 0.0, 1.0)
    kick_raw = np.clip(
        np.maximum(transient_n * 0.95, bass_peak * 0.90) * (0.35 + 0.65 * rms_n),
        0.0,
        1.0,
    )
    kick = smooth_envelope(
        kick_raw,
        attack=_scale_alpha(1.0, fps),
        release=_scale_alpha(0.38, fps),
    )

    # セクション連動フェード係数: 静かなAメロでは0付近、サビ／ドロップで滑らかに立ち上がり持続
    sec_win = max(1, min(n_frames, max(7, int(round(fps * 1.4)))))
    rms_sec = np.convolve(rms, np.ones(sec_win, dtype=np.float32) / sec_win, mode="same")
    s_lo = float(np.percentile(rms_sec, 25.0))
    s_hi = float(np.percentile(rms_sec, 92.0))
    sec_norm = np.clip((rms_sec - s_lo) / max(s_hi - s_lo, 1e-6), 0.0, 1.0)
    # Smoothstep (0.25..0.75) で静かなパートをクリアに保ち、サビでじわっとフェードイン
    t_s = np.clip((sec_norm - 0.25) / 0.50, 0.0, 1.0)
    sec_curve = (t_s * t_s * (3.0 - 2.0 * t_s)).astype(np.float32)
    section = smooth_envelope(
        sec_curve,
        attack=_scale_alpha(0.28, fps),
        release=_scale_alpha(0.09, fps),
    )

    return AudioFeatures(
        spectrum=spec_smooth,
        bass=bass,
        mid=mid,
        high=high,
        rms=rms,
        kick=kick,
        section=section,
        duration=duration,
        n_frames=n_frames,
    )


# =============================================================================
# Image-Adaptive Color Theme & Cropping
# =============================================================================

def load_square_image(
    image_path: str,
    size: int,
    crop_x: float = 0.5,
    crop_y: float = 0.5,
    crop_scale: float = 1.0,
) -> np.ndarray:
    """画像を指定位置・ズームでトリミングして正方形に整形する。"""
    try:
        img = Image.open(image_path)
        img = ImageOps.exif_transpose(img)
    except Exception as exc:
        raise VisualizerError(
            "E_IMAGE_LOAD",
            f"画像を読み込めませんでした: {exc}",
        ) from exc

    # 透過画像はアプリ背景色に合成する（convert("RGB") の黒背景を避ける）
    if img.mode in ("RGBA", "LA") or (
        img.mode == "P" and "transparency" in img.info
    ):
        rgba = img.convert("RGBA")
        background = Image.new("RGB", rgba.size, (10, 10, 15))
        background.paste(rgba, mask=rgba.getchannel("A"))
        img = background
    else:
        img = img.convert("RGB")

    w, h = img.size
    if w <= 0 or h <= 0:
        raise VisualizerError("E_IMAGE_LOAD", "画像のサイズが不正です。")
    if w * h > 100_000_000:
        raise VisualizerError(
            "E_IMAGE_LOAD",
            "画像が大きすぎます（1億画素超）。別の画像を選択してください。",
        )

    scale = float(np.clip(crop_scale, 0.05, 1.0))
    side = max(1, int(round(min(w, h) * scale)))
    side = min(side, min(w, h))
    cx = float(np.clip(crop_x, 0.0, 1.0))
    cy = float(np.clip(crop_y, 0.0, 1.0))
    left = int(round((w - side) * cx))
    top = int(round((h - side) * cy))
    left = max(0, min(left, w - side))
    top = max(0, min(top, h - side))
    img = img.crop((left, top, left + side, top + side))
    img = img.resize((size, size), Image.Resampling.LANCZOS)
    return np.array(img, dtype=np.uint8)


def extract_theme_colors(
    img: np.ndarray, rng: Optional[np.random.Generator] = None
) -> Tuple[Tuple[int, int, int], Tuple[int, int, int]]:
    """
    元画像のキーカラー（上位1〜3色の主要・アクセント色相）を抽出し、
    背景を邪魔せず視認性を保つ高明度・低彩度のパステル調テーマ色（V:92-97%, S:14-27%）と
    暗色アクセントを自動生成する。
    """
    ensure_cv2()
    small = cv2.resize(img, (64, 64), interpolation=cv2.INTER_AREA)
    pixels_rgb = small.reshape(-1, 3).astype(np.float32)

    lum = 0.299 * pixels_rgb[:, 0] + 0.587 * pixels_rgb[:, 1] + 0.114 * pixels_rgb[:, 2]
    dark_px = pixels_rgb[lum <= np.percentile(lum, 15.0)]
    dark_mean = dark_px.mean(axis=0) if len(dark_px) > 0 else np.array([20.0, 22.0, 32.0])
    dark_rgb = tuple(int(np.clip(c * 0.65, 10, 56)) for c in dark_mean)

    hsv = cv2.cvtColor(small, cv2.COLOR_RGB2HSV).reshape(-1, 3).astype(np.float32)
    h_deg = hsv[:, 0] * 2.0
    s_norm = hsv[:, 1] / 255.0
    v_norm = hsv[:, 2] / 255.0

    # 有彩色ピクセルが少ない（モノクロ系など）場合はクリーンなオフホワイトにフォールバック
    valid = (s_norm >= 0.16) & (v_norm >= 0.18)
    if np.count_nonzero(valid) < max(20, int(len(h_deg) * 0.02)):
        return (248, 248, 250), dark_rgb

    vh = h_deg[valid]
    vs = s_norm[valid]
    vv = v_norm[valid]
    weights = (vs ** 1.2) * (0.35 + 0.65 * vv)

    n_bins = 36
    hist, _ = np.histogram(vh, bins=n_bins, range=(0.0, 360.0), weights=weights)
    smooth_hist = 0.20 * np.roll(hist, -1) + 0.60 * hist + 0.20 * np.roll(hist, 1)

    order = np.argsort(smooth_hist)[::-1]
    max_w = float(smooth_hist[order[0]])
    peaks: List[Tuple[float, float]] = []
    for idx in order:
        w_val = float(smooth_hist[idx])
        if w_val <= 0.0 or (peaks and w_val < max_w * 0.25):
            continue
        center_deg = (int(idx) + 0.5) * (360.0 / n_bins)
        if all(min(abs(center_deg - p[0]), 360.0 - abs(center_deg - p[0])) >= 35.0 for p in peaks):
            peaks.append((center_deg, w_val))
        if len(peaks) >= 3:
            break

    if not peaks:
        return (248, 248, 250), dark_rgb

    if rng is not None and len(peaks) > 1:
        p_weights = np.array([p[1] for p in peaks], dtype=np.float64)
        probs = p_weights / p_weights.sum()
        chosen_idx = int(rng.choice(len(peaks), p=probs))
    else:
        chosen_idx = 0

    peak_deg = peaks[chosen_idx][0]
    ang_diff = np.abs(((vh - peak_deg + 180.0) % 360.0) - 180.0)
    near = ang_diff <= 18.0
    if np.any(near):
        rad = np.deg2rad(vh[near])
        nw = weights[near]
        sin_m = float(np.sum(np.sin(rad) * nw))
        cos_m = float(np.sum(np.cos(rad) * nw))
        exact_hue = (math.degrees(math.atan2(sin_m, cos_m)) + 360.0) % 360.0
        cluster_sat = float(np.average(vs[near], weights=nw))
    else:
        exact_hue = peak_deg
        cluster_sat = 0.45

    target_s = float(np.clip(0.13 + 0.15 * cluster_sat, 0.14, 0.27))
    target_v = float(rng.uniform(0.92, 0.965)) if rng is not None else 0.945

    r, g, b = colorsys.hsv_to_rgb(exact_hue / 360.0, target_s, target_v)
    theme_rgb = (int(round(r * 255)), int(round(g * 255)), int(round(b * 255)))
    return theme_rgb, dark_rgb


def build_outer_frame_overlay(
    size: int,
    theme_rgb: Tuple[int, int, int],
    dark_rgb: Tuple[int, int, int],
) -> Tuple[np.ndarray, np.ndarray]:
    """角丸テーマ枠＋左下45度斜めカット＋暗色三角ノッチのRGBAオーバーレイを生成する。"""
    s2 = size * 2
    bw = int(round(s2 * 0.036))
    r_outer = int(round(s2 * 0.038))
    r_inner = int(round(s2 * 0.022))

    canvas = Image.new("RGBA", (s2, s2), (0, 0, 0, 255))
    draw = ImageDraw.Draw(canvas)
    draw.rounded_rectangle([0, 0, s2 - 1, s2 - 1], radius=r_outer, fill=(*theme_rgb, 255))

    mask = Image.new("L", (s2, s2), 255)
    mdraw = ImageDraw.Draw(mask)
    mdraw.rounded_rectangle([bw, bw, s2 - bw - 1, s2 - bw - 1], radius=r_inner, fill=0)

    chamfer_y = int(round(s2 * 0.725))
    chamfer_x = int(round(s2 * 0.275))
    mdraw.polygon([(0, chamfer_y), (chamfer_x, s2), (0, s2)], fill=255)

    outer_mask = Image.new("L", (s2, s2), 0)
    odraw = ImageDraw.Draw(outer_mask)
    odraw.rounded_rectangle([0, 0, s2 - 1, s2 - 1], radius=r_outer, fill=255)

    m_arr = np.array(mask, dtype=np.uint8)
    o_arr = np.array(outer_mask, dtype=np.uint8)
    final_alpha = np.where(o_arr == 0, 255, m_arr).astype(np.uint8)

    c_arr = np.array(canvas, dtype=np.uint8)
    c_arr[:, :, 3] = final_alpha
    frame_img = Image.fromarray(c_arr, mode="RGBA")
    fdraw = ImageDraw.Draw(frame_img)

    p1 = (int(round(s2 * 0.036)), int(round(s2 * 0.845)))
    p2 = (int(round(s2 * 0.155)), int(round(s2 * 0.845)))
    p3 = (int(round(s2 * 0.155)), int(round(s2 * 0.964)))
    fdraw.polygon([p1, p2, p3], fill=(*dark_rgb, 255))

    n_x0 = int(round(s2 * 0.128))
    n_y0 = int(round(s2 * 0.885))
    n_x1 = int(round(s2 * 0.160))
    n_y1 = int(round(s2 * 0.928))
    fdraw.rectangle([n_x0, n_y0, n_x1, n_y1], fill=(*theme_rgb, 255))

    frame_img = frame_img.resize((size, size), Image.Resampling.LANCZOS)
    rgba = np.array(frame_img, dtype=np.uint8)
    rgb = rgba[:, :, :3].astype(np.float32)
    alpha = (rgba[:, :, 3:4].astype(np.float32)) / 255.0
    return rgb, alpha


def build_regional_mosaic_layer(img: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """主役を残しつつ空や水面などに大胆に入る選択的エリアモザイクを生成する。"""
    ensure_cv2()
    h, w = img.shape[:2]
    out = img.copy()

    coarse_res = max(10, w // 28)
    mid_res = max(16, w // 18)
    mosaic_coarse = cv2.resize(
        cv2.resize(img, (coarse_res, coarse_res), interpolation=cv2.INTER_AREA),
        (w, h),
        interpolation=cv2.INTER_NEAREST,
    )
    mosaic_mid = cv2.resize(
        cv2.resize(img, (mid_res, mid_res), interpolation=cv2.INTER_AREA),
        (w, h),
        interpolation=cv2.INTER_NEAREST,
    )

    zones = [
        (0.56, 0.68, 0.94, 0.95, mosaic_coarse, 0.88),
        (0.04, 0.04, 0.34, 0.24, mosaic_mid, 0.72),
        (0.64, 0.04, 0.95, 0.22, mosaic_mid, 0.60),
        (0.04, 0.62, 0.28, 0.86, mosaic_coarse, 0.78),
    ]
    for _ in range(4):
        zx = float(rng.uniform(0.08, 0.78))
        zy = float(rng.uniform(0.08, 0.78))
        zw = float(rng.uniform(0.10, 0.20))
        zh = float(rng.uniform(0.08, 0.16))
        zones.append((zx, zy, min(0.96, zx + zw), min(0.96, zy + zh), mosaic_mid, 0.65))

    out_f = out.astype(np.float32)
    for x0n, y0n, x1n, y1n, m_src, alpha in zones:
        x0, y0 = int(round(x0n * w)), int(round(y0n * h))
        x1, y1 = int(round(x1n * w)), int(round(y1n * h))
        out_f[y0:y1, x0:x1] = out_f[y0:y1, x0:x1] * (1.0 - alpha) + m_src[y0:y1, x0:x1].astype(np.float32) * alpha

    return np.clip(out_f, 0, 255).astype(np.uint8)


# =============================================================================
# Procedural Corner Polyomino Objects & HUD Layout (v5)
# =============================================================================

@dataclass
class CornerBlock:
    """
    左上・右下コーナーオブジェクトを構成する1つの矩形ブロック。
    クラスタ基準点 (anchor_x, anchor_y) に対する相対配置と、
    スケーリング時の固定基準点 (pivot_x, pivot_y: 0.0..1.0) を持つことで、
    ブロック同士が離れすぎず有機的に膨張・収縮（モーフィング）する。
    """
    dx: float           # クラスタ基準点からのXオフセット (正規化座標)
    dy: float           # クラスタ基準点からのYオフセット (正規化座標)
    w: float            # 基準幅 (正規化座標)
    h: float            # 基準高さ (正規化座標)
    pivot_x: float      # スケール時のX固定位置 (0.0=左端, 0.5=中央, 1.0=右端)
    pivot_y: float      # スケール時のY固定位置 (0.0=上端, 0.5=中央, 1.0=下端)
    channel_x: str      # 横伸縮に連動する帯域 ("bass", "mid", "high")
    channel_y: str      # 縦伸縮に連動する帯域 ("bass", "mid", "high")
    amp_x: float        # 横伸縮のオーディオ感度
    amp_y: float        # 縦伸縮のオーディオ感度
    lfo_freq: float     # 緩やかな呼吸LFOの角速度
    lfo_phase: float    # LFO位相
    slide_x: float = 0.0  # わずかな横揺れストローク
    slide_y: float = 0.0  # わずかな縦揺れストローク


@dataclass
class CornerCluster:
    """左上・右下コーナーに配置する多ブロック幾何学オブジェクト"""
    style_name: str
    anchor_x: float
    anchor_y: float
    blocks: List[CornerBlock]


def _j(rng: np.random.Generator, base: float, spread: float = 0.14) -> float:
    """基準値に対してランダムなゆらぎ (±spread倍率) を与える。"""
    return float(base * rng.uniform(1.0 - spread, 1.0 + spread))


def generate_tl_cluster(rng: np.random.Generator) -> CornerCluster:
    """
    左上コーナーのプロシージャル幾何学オブジェクトを生成する。
    参考動画3本の実測バリエーション (昇り階段 / 降り階段 / 縦長Z・L / フックL / 3段ステップ) を再現。
    """
    style = int(rng.integers(0, 5))
    ax = float(rng.uniform(0.056, 0.072))
    ay = float(rng.uniform(0.056, 0.072))
    ph0 = float(rng.uniform(0.0, math.tau))

    if style == 0:
        # 昇り階段 / 逆Z型 (Bram's Bane型: 右上ブロック＋左下ブロックが角で接続)
        w1, h1 = _j(rng, 0.115), _j(rng, 0.056)
        w2, h2 = _j(rng, 0.095), _j(rng, 0.068)
        overlap_x = _j(rng, 0.022, 0.25)
        overlap_y = _j(rng, 0.008, 0.30)
        blocks = [
            # 右上ブロック (左下角をアンカーにして右上へ膨張)
            CornerBlock(
                dx=w2 - overlap_x, dy=0.0, w=w1, h=h1,
                pivot_x=0.0, pivot_y=1.0,
                channel_x="bass", channel_y="mid", amp_x=0.34, amp_y=0.28,
                lfo_freq=float(rng.uniform(0.75, 1.05)), lfo_phase=ph0,
            ),
            # 左下ブロック (右上角をアンカーにして左下へ膨張)
            CornerBlock(
                dx=0.0, dy=h1 - overlap_y, w=w2, h=h2,
                pivot_x=1.0, pivot_y=0.0,
                channel_x="mid", channel_y="bass", amp_x=0.30, amp_y=0.34,
                lfo_freq=float(rng.uniform(0.90, 1.25)), lfo_phase=ph0 + 1.4,
            ),
        ]
        return CornerCluster("tl_ascending_step", ax, ay, blocks)

    elif style == 1:
        # 降り階段 / Z型 (Ocean Breeze Dream型: 左上ブロック＋右下ブロックが斜めに接続)
        w1, h1 = _j(rng, 0.068), _j(rng, 0.072)
        w2, h2 = _j(rng, 0.078), _j(rng, 0.088)
        overlap_x = _j(rng, 0.016, 0.25)
        overlap_y = _j(rng, 0.020, 0.25)
        blocks = [
            CornerBlock(
                dx=0.0, dy=0.0, w=w1, h=h1,
                pivot_x=1.0, pivot_y=1.0,
                channel_x="bass", channel_y="bass", amp_x=0.32, amp_y=0.30,
                lfo_freq=float(rng.uniform(0.80, 1.10)), lfo_phase=ph0,
            ),
            CornerBlock(
                dx=w1 - overlap_x, dy=h1 - overlap_y, w=w2, h=h2,
                pivot_x=0.0, pivot_y=0.0,
                channel_x="mid", channel_y="bass", amp_x=0.28, amp_y=0.36,
                lfo_freq=float(rng.uniform(1.00, 1.35)), lfo_phase=ph0 + 1.8,
            ),
        ]
        return CornerCluster("tl_descending_step", ax, ay, blocks)

    elif style == 2:
        # 縦長ステップ / 4字型 (Endless Summer Rhythm型: 左上縦長＋右下背高ブロックが重なる)
        w1, h1 = _j(rng, 0.062), _j(rng, 0.105)
        w2, h2 = _j(rng, 0.076), _j(rng, 0.125)
        overlap_x = _j(rng, 0.012, 0.25)
        blocks = [
            CornerBlock(
                dx=0.0, dy=0.0, w=w1, h=h1,
                pivot_x=0.0, pivot_y=0.0,
                channel_x="bass", channel_y="mid", amp_x=0.26, amp_y=0.32,
                lfo_freq=float(rng.uniform(0.75, 1.05)), lfo_phase=ph0,
            ),
            CornerBlock(
                dx=w1 - overlap_x, dy=h1 * float(rng.uniform(0.52, 0.68)), w=w2, h=h2,
                pivot_x=0.0, pivot_y=0.3,
                channel_x="mid", channel_y="bass", amp_x=0.30, amp_y=0.34,
                lfo_freq=float(rng.uniform(0.95, 1.30)), lfo_phase=ph0 + 2.1,
            ),
        ]
        return CornerCluster("tl_tall_step", ax, ay, blocks)

    elif style == 3:
        # 肉厚L字 / 逆Lフック型 (縦柱＋横張り出し＋小タブ)
        flip_v = bool(rng.integers(0, 2))
        stem_w, stem_h = _j(rng, 0.056), _j(rng, 0.145)
        arm_w, arm_h = _j(rng, 0.125), _j(rng, 0.054)
        arm_y = 0.0 if not flip_v else (stem_h - arm_h)
        blocks = [
            CornerBlock(
                dx=0.0, dy=0.0, w=stem_w, h=stem_h,
                pivot_x=0.0, pivot_y=0.0 if not flip_v else 1.0,
                channel_x="mid", channel_y="bass", amp_x=0.24, amp_y=0.34,
                lfo_freq=float(rng.uniform(0.80, 1.15)), lfo_phase=ph0,
            ),
            CornerBlock(
                dx=0.0, dy=arm_y, w=arm_w, h=arm_h,
                pivot_x=0.0, pivot_y=0.0 if not flip_v else 1.0,
                channel_x="bass", channel_y="mid", amp_x=0.36, amp_y=0.24,
                lfo_freq=float(rng.uniform(0.95, 1.30)), lfo_phase=ph0 + 1.5,
            ),
        ]
        if bool(rng.integers(0, 2)):
            # 反対側の端に小さなアクセントステップを追加
            blocks.append(
                CornerBlock(
                    dx=arm_w - _j(rng, 0.036),
                    dy=(arm_h if not flip_v else arm_y - _j(rng, 0.032)),
                    w=_j(rng, 0.044), h=_j(rng, 0.038),
                    pivot_x=1.0, pivot_y=0.5,
                    channel_x="high", channel_y="mid", amp_x=0.30, amp_y=0.30,
                    lfo_freq=float(rng.uniform(1.10, 1.50)), lfo_phase=ph0 + 3.0,
                )
            )
        return CornerCluster("tl_chunky_L", ax, ay, blocks)

    else:
        # 3ブロック段差クラスタ (中央コア＋上下に互い違いの張り出し)
        cw, ch = _j(rng, 0.072), _j(rng, 0.072)
        blocks = [
            CornerBlock(
                dx=0.032, dy=0.036, w=cw, h=ch,
                pivot_x=0.5, pivot_y=0.5,
                channel_x="bass", channel_y="bass", amp_x=0.32, amp_y=0.32,
                lfo_freq=float(rng.uniform(0.75, 1.05)), lfo_phase=ph0,
            ),
            CornerBlock(
                dx=0.0, dy=0.0, w=_j(rng, 0.058), h=_j(rng, 0.046),
                pivot_x=1.0, pivot_y=1.0,
                channel_x="mid", channel_y="high", amp_x=0.30, amp_y=0.26,
                lfo_freq=float(rng.uniform(1.00, 1.35)), lfo_phase=ph0 + 1.2,
            ),
            CornerBlock(
                dx=0.032 + cw - _j(rng, 0.018), dy=0.036 + ch - _j(rng, 0.022),
                w=_j(rng, 0.062), h=_j(rng, 0.056),
                pivot_x=0.0, pivot_y=0.0,
                channel_x="mid", channel_y="bass", amp_x=0.28, amp_y=0.34,
                lfo_freq=float(rng.uniform(0.90, 1.25)), lfo_phase=ph0 + 2.6,
            ),
        ]
        return CornerCluster("tl_tri_step", ax, ay, blocks)


def generate_br_cluster(rng: np.random.Generator) -> CornerCluster:
    """
    右下コーナーのプロシージャル幾何学オブジェクトを生成する。
    参考動画3本の実測バリエーション (逆L＋浮遊バー / 肉厚L字 / ステップT字 / スクエア＋フック / 階段ブロック) を再現。
    """
    style = int(rng.integers(0, 5))
    ax = float(rng.uniform(0.895, 0.916))
    ay = float(rng.uniform(0.895, 0.918))
    ph0 = float(rng.uniform(0.0, math.tau))

    if style == 0:
        # 逆Lオーバーハング＋上部浮遊バー (Bram's Bane型)
        top_w, top_h = _j(rng, 0.132), _j(rng, 0.046)
        leg_w, leg_h = _j(rng, 0.088), _j(rng, 0.072)
        blocks = [
            # 上の横バー (右端基準で左へ伸縮)
            CornerBlock(
                dx=-top_w, dy=-leg_h - top_h * 0.45, w=top_w, h=top_h,
                pivot_x=1.0, pivot_y=0.5,
                channel_x="bass", channel_y="mid", amp_x=0.32, amp_y=0.24,
                lfo_freq=float(rng.uniform(0.80, 1.10)), lfo_phase=ph0,
            ),
            # 右下の太い下がりブロック (右上基準で左下へ膨張)
            CornerBlock(
                dx=-leg_w, dy=-leg_h, w=leg_w, h=leg_h,
                pivot_x=1.0, pivot_y=0.0,
                channel_x="mid", channel_y="bass", amp_x=0.28, amp_y=0.34,
                lfo_freq=float(rng.uniform(0.95, 1.25)), lfo_phase=ph0 + 1.4,
            ),
            # 上方に隙間を空けて浮かぶ横アクセントバー
            CornerBlock(
                dx=-_j(rng, 0.118), dy=-leg_h - top_h - _j(rng, 0.068),
                w=_j(rng, 0.072), h=_j(rng, 0.026),
                pivot_x=0.5, pivot_y=0.5,
                channel_x="high", channel_y="mid", amp_x=0.34, amp_y=0.20,
                lfo_freq=float(rng.uniform(0.75, 1.10)), lfo_phase=ph0 + 2.5,
                slide_x=0.014,
            ),
        ]
        return CornerCluster("br_overhang_L", ax, ay, blocks)

    elif style == 1:
        # 肉厚L字 / ステップアップ型 (Ocean Breeze Dream型: 左縦柱＋右下横足)
        stem_w, stem_h = _j(rng, 0.054), _j(rng, 0.128)
        foot_w, foot_h = _j(rng, 0.118), _j(rng, 0.062)
        blocks = [
            CornerBlock(
                dx=-foot_w, dy=-stem_h, w=stem_w, h=stem_h,
                pivot_x=0.0, pivot_y=1.0,
                channel_x="mid", channel_y="bass", amp_x=0.24, amp_y=0.36,
                lfo_freq=float(rng.uniform(0.80, 1.15)), lfo_phase=ph0,
            ),
            CornerBlock(
                dx=-foot_w, dy=-foot_h, w=foot_w, h=foot_h,
                pivot_x=0.0, pivot_y=1.0,
                channel_x="bass", channel_y="mid", amp_x=0.34, amp_y=0.26,
                lfo_freq=float(rng.uniform(0.95, 1.30)), lfo_phase=ph0 + 1.7,
            ),
        ]
        return CornerCluster("br_chunky_L", ax, ay, blocks)

    elif style == 2:
        # ステップT字 / クロスフック型 (Endless Summer Rhythm型: 左縦軸＋右中段アーム＋右下段差)
        stem_w, stem_h = _j(rng, 0.056), _j(rng, 0.145)
        arm_w, arm_h = _j(rng, 0.135), _j(rng, 0.046)
        sub_w, sub_h = _j(rng, 0.072), _j(rng, 0.052)
        blocks = [
            # 左寄りの縦幹
            CornerBlock(
                dx=-arm_w + _j(rng, 0.012), dy=-stem_h, w=stem_w, h=stem_h,
                pivot_x=0.0, pivot_y=0.5,
                channel_x="mid", channel_y="bass", amp_x=0.22, amp_y=0.34,
                lfo_freq=float(rng.uniform(0.80, 1.10)), lfo_phase=ph0,
            ),
            # 右に突き出す中段バー
            CornerBlock(
                dx=-arm_w, dy=-stem_h * 0.62, w=arm_w, h=arm_h,
                pivot_x=0.0, pivot_y=0.5,
                channel_x="bass", channel_y="mid", amp_x=0.36, amp_y=0.24,
                lfo_freq=float(rng.uniform(1.00, 1.35)), lfo_phase=ph0 + 1.3,
            ),
            # 右下寄りの補助ブロック
            CornerBlock(
                dx=-sub_w - _j(rng, 0.015), dy=-sub_h, w=sub_w, h=sub_h,
                pivot_x=1.0, pivot_y=1.0,
                channel_x="mid", channel_y="high", amp_x=0.28, amp_y=0.30,
                lfo_freq=float(rng.uniform(0.90, 1.25)), lfo_phase=ph0 + 2.7,
            ),
        ]
        return CornerCluster("br_stepped_T", ax, ay, blocks)

    elif style == 3:
        # 膨張スクエア＋下部Lフック (v4由来の洗練版)
        sq_s = _j(rng, 0.095)
        hook_w, hook_h = _j(rng, 0.105), _j(rng, 0.040)
        hook_th = _j(rng, 0.020)
        gap = _j(rng, 0.020)
        blocks = [
            CornerBlock(
                dx=-sq_s, dy=-hook_h - gap - sq_s, w=sq_s, h=sq_s,
                pivot_x=1.0, pivot_y=1.0,
                channel_x="bass", channel_y="bass", amp_x=0.38, amp_y=0.38,
                lfo_freq=float(rng.uniform(0.80, 1.10)), lfo_phase=ph0,
            ),
            CornerBlock(
                dx=-hook_w, dy=-hook_h, w=hook_w, h=hook_th * 0.6,
                pivot_x=1.0, pivot_y=0.0,
                channel_x="mid", channel_y="high", amp_x=0.22, amp_y=0.14,
                lfo_freq=float(rng.uniform(1.00, 1.30)), lfo_phase=ph0 + 1.5,
            ),
            CornerBlock(
                dx=-hook_th, dy=-hook_h, w=hook_th, h=hook_h,
                pivot_x=1.0, pivot_y=1.0,
                channel_x="high", channel_y="mid", amp_x=0.16, amp_y=0.24,
                lfo_freq=float(rng.uniform(1.00, 1.30)), lfo_phase=ph0 + 2.0,
            ),
        ]
        return CornerCluster("br_square_hook", ax, ay, blocks)

    else:
        # 階段ステップ型 (2ブロックが対角に接続して独立伸縮)
        mirror = bool(rng.integers(0, 2))
        w1, h1 = _j(rng, 0.088), _j(rng, 0.068)
        w2, h2 = _j(rng, 0.094), _j(rng, 0.066)
        ovx, ovy = _j(rng, 0.020), _j(rng, 0.014)
        if not mirror:
            blocks = [
                CornerBlock(
                    dx=-(w1 + w2 - ovx), dy=-(h1 + h2 - ovy), w=w1, h=h1,
                    pivot_x=1.0, pivot_y=1.0,
                    channel_x="mid", channel_y="bass", amp_x=0.30, amp_y=0.32,
                    lfo_freq=float(rng.uniform(0.80, 1.15)), lfo_phase=ph0,
                ),
                CornerBlock(
                    dx=-w2, dy=-h2, w=w2, h=h2,
                    pivot_x=0.0, pivot_y=0.0,
                    channel_x="bass", channel_y="mid", amp_x=0.34, amp_y=0.30,
                    lfo_freq=float(rng.uniform(0.95, 1.30)), lfo_phase=ph0 + 1.9,
                ),
            ]
        else:
            blocks = [
                CornerBlock(
                    dx=-w1, dy=-(h1 + h2 - ovy), w=w1, h=h1,
                    pivot_x=0.0, pivot_y=1.0,
                    channel_x="bass", channel_y="mid", amp_x=0.34, amp_y=0.30,
                    lfo_freq=float(rng.uniform(0.80, 1.15)), lfo_phase=ph0,
                ),
                CornerBlock(
                    dx=-(w1 + w2 - ovx), dy=-h2, w=w2, h=h2,
                    pivot_x=1.0, pivot_y=0.0,
                    channel_x="mid", channel_y="bass", amp_x=0.30, amp_y=0.34,
                    lfo_freq=float(rng.uniform(0.95, 1.30)), lfo_phase=ph0 + 1.9,
                ),
            ]
        return CornerCluster("br_stair_step", ax, ay, blocks)


@dataclass
class VerticalRail:
    """画面を縦断する細いガイドラインレール（左側定位置 x=0.285 基準で微細に揺れる）"""
    x_norm: float
    osc_freq: float
    osc_amp: float
    osc_phase: float
    kick_dir: float       # +1.0 or -1.0


@dataclass
class HorizontalAccentBar:
    """下部や空きエリアに配置する横アクセントバー（位置・幅・高さ・連動帯域をランダム化）"""
    x_norm: float
    y_norm: float
    w_norm: float
    h_norm: float
    channel: str          # "bass", "mid", "high"
    osc_freq: float
    osc_amp: float
    osc_phase: float


@dataclass
class SegmentedBarColumn:
    """
    固定ギャップ帯をまたぎながら定位置でゆっくり往復伸縮・収縮する縦バー。
    本数・横位置・太さ・上下範囲・レール追従の有無をシードごとにランダム生成する。
    """
    x_norm: float
    width_norm: float
    base_y0: float        # 基準の上端 (正規化座標)
    base_y1: float        # 基準の下端 (正規化座標)
    amp: float            # 伸縮・往復のストローク幅 (正規化座標)
    period: float         # 1往復の周期 (秒)
    phase: float          # 初期位相 (ラジアン)
    mode: str             # "shift" (上下端が同方向に往復) or "breathe" (上下端が逆方向に伸縮)
    attach_rail_idx: Optional[int] = None   # 追従するレール番号 (Noneなら独立配置)
    attach_side: int = -1                   # -1=レール左側, +1=レール右側
    attach_gap: float = 0.010               # レールからの隙間 (正規化座標)
    snap_dir: float = 0.5                   # ビート時の横スナップ係数


@dataclass
class HUDLayout:
    """シードごとに生成されるプロシージャル幾何学HUDの配置パラメータ"""
    tl_cluster: CornerCluster
    br_cluster: CornerCluster
    rails: List[VerticalRail]
    l_frame_x: float
    l_frame_y: float
    top_tab_w: float
    top_tab_side: int                       # +1=右へ伸ばす, -1=左へ伸ばす
    columns: List[SegmentedBarColumn]
    h_bars: List[HorizontalAccentBar]
    gap_bands: List[Tuple[float, float]]    # 縦バーを分断する固定水平隙間帯 [(y0, y1), ...]


def generate_hud_layout(rng: np.random.Generator) -> HUDLayout:
    """コーナー多形状・細線レール・縦バー群・横アクセントバー・L字枠をシードごとに広くランダム生成する。"""
    tl_cluster = generate_tl_cluster(rng)
    br_cluster = generate_br_cluster(rng)

    # 1. 細い縦レールは左側の定位置（x_norm=0.285、左下斜めカット上端付近）に1本固定配置
    #    （右上L字フレームと同じ線幅で描画し、再生中は定位置を中心に微細にスライドする）
    rails: List[VerticalRail] = [
        VerticalRail(
            x_norm=0.285,
            osc_freq=float(rng.uniform(0.55, 0.85)),
            osc_amp=float(rng.uniform(0.010, 0.016)),
            osc_phase=float(rng.uniform(0.0, math.tau)),
            kick_dir=float(rng.choice([-1.0, 1.0])),
        )
    ]

    # 2. 右上L字フレームは本家4動画に合わせて固定サイズ（x=0.535, y=0.275）で配置
    l_frame_x = 0.535
    l_frame_y = 0.275
    top_tab_w = 0.068
    top_tab_side = 1

    # 3. 縦バーを分断する固定水平スリット（中央スペクトラム帯＋下部1〜2スリットをランダム化）
    slit1_y = float(rng.uniform(0.675, 0.740))
    slit1_h = float(rng.uniform(0.022, 0.036))
    gap_bands: List[Tuple[float, float]] = [
        (0.375, 0.625),
        (slit1_y, slit1_y + slit1_h),
    ]
    if bool(rng.integers(0, 2)):
        slit2_y = float(rng.uniform(max(slit1_y + slit1_h + 0.075, 0.820), 0.885))
        slit2_h = float(rng.uniform(0.020, 0.032))
        gap_bands.append((slit2_y, slit2_y + slit2_h))

    # 4. 縦バーを2〜4本ランダム生成（太さ・上下範囲・レール追従/独立を自由に変化）
    n_cols = int(rng.choice([2, 3, 4], p=[0.25, 0.50, 0.25]))
    columns: List[SegmentedBarColumn] = []
    placed_xs: List[float] = []

    # 55%の確率でいずれかのレールに隣接するバーを1本だけ作る（左右どちら側かもランダム）
    if float(rng.random()) < 0.55:
        r_idx = int(rng.integers(0, len(rails)))
        side = int(rng.choice([-1, 1]))
        w_n = float(rng.uniform(0.008, 0.021))
        gap_n = float(rng.uniform(0.006, 0.022))
        span_kind = str(rng.choice(["lower", "full", "upper_mid"], p=[0.50, 0.35, 0.15]))
        if span_kind == "lower":
            y0, y1 = float(rng.uniform(0.63, 0.71)), float(rng.uniform(0.88, 0.95))
        elif span_kind == "full":
            y0, y1 = float(rng.uniform(0.18, 0.31)), float(rng.uniform(0.82, 0.94))
        else:
            y0, y1 = float(rng.uniform(0.14, 0.28)), float(rng.uniform(0.67, 0.78))
        approx_x = rails[r_idx].x_norm + side * (gap_n + w_n)
        placed_xs.append(approx_x)
        columns.append(
            SegmentedBarColumn(
                x_norm=approx_x,
                width_norm=w_n,
                base_y0=y0,
                base_y1=y1,
                amp=float(rng.uniform(0.035, 0.068)),
                period=float(rng.uniform(8.0, 12.5)),
                phase=float(rng.uniform(0.0, math.tau)),
                mode=str(rng.choice(["breathe", "shift"])),
                attach_rail_idx=r_idx,
                attach_side=side,
                attach_gap=gap_n,
                snap_dir=0.0,
            )
        )

    # 残りの縦バーを独立配置（互いに重ならないよう間隔を確保）
    attempts = 0
    while len(columns) < n_cols and attempts < 40:
        attempts += 1
        cx = float(rng.uniform(0.17, 0.82))
        if any(abs(cx - px) < 0.105 for px in placed_xs):
            continue
        placed_xs.append(cx)
        w_n = float(rng.uniform(0.008, 0.022))
        span_kind = str(rng.choice(["full", "lower", "upper_mid"], p=[0.48, 0.30, 0.22]))
        if span_kind == "full":
            y0, y1 = float(rng.uniform(0.18, 0.32)), float(rng.uniform(0.78, 0.94))
        elif span_kind == "lower":
            y0, y1 = float(rng.uniform(0.63, 0.72)), float(rng.uniform(0.88, 0.95))
        else:
            y0, y1 = float(rng.uniform(0.16, 0.29)), float(rng.uniform(0.66, 0.78))
        columns.append(
            SegmentedBarColumn(
                x_norm=cx,
                width_norm=w_n,
                base_y0=y0,
                base_y1=y1,
                amp=float(rng.uniform(0.035, 0.065)),
                period=float(rng.uniform(8.2, 13.0)),
                phase=float(rng.uniform(0.0, math.tau)),
                mode=str(rng.choice(["breathe", "shift"])),
                attach_rail_idx=None,
                snap_dir=float(rng.choice([-0.55, 0.55])),
            )
        )

    # 5. 横アクセントバーを1〜2本ランダム配置（下部中央・左下寄り・右下寄りなど幅広く変化）
    n_hbars = int(rng.choice([1, 2], p=[0.65, 0.35]))
    h_bars: List[HorizontalAccentBar] = []
    for hb_i in range(n_hbars):
        bw = float(rng.uniform(0.045, 0.120))
        bh = float(rng.uniform(0.015, 0.028))
        if hb_i == 0:
            bx = float(rng.uniform(0.26, 0.66))
            by = float(rng.uniform(0.66, 0.88))
        else:
            bx = float(rng.uniform(0.28, 0.64))
            by = float(rng.uniform(0.14, 0.30))
        h_bars.append(
            HorizontalAccentBar(
                x_norm=bx,
                y_norm=by,
                w_norm=bw,
                h_norm=bh,
                channel=str(rng.choice(["bass", "mid", "high"])),
                osc_freq=float(rng.uniform(0.70, 1.25)),
                osc_amp=float(rng.uniform(0.012, 0.026)),
                osc_phase=float(rng.uniform(0.0, math.tau)),
            )
        )

    return HUDLayout(
        tl_cluster=tl_cluster,
        br_cluster=br_cluster,
        rails=rails,
        l_frame_x=l_frame_x,
        l_frame_y=l_frame_y,
        top_tab_w=top_tab_w,
        top_tab_side=top_tab_side,
        columns=columns,
        h_bars=h_bars,
        gap_bands=gap_bands,
    )


def subtract_intervals(
    y0: float, y1: float, gaps: List[Tuple[float, float]]
) -> List[Tuple[float, float]]:
    """区間 [y0, y1] から固定ギャップ帯をくり抜いた可視セグメント一覧を返す。"""
    segs = [(y0, y1)]
    for g0, g1 in gaps:
        next_segs = []
        for s0, s1 in segs:
            if s1 <= g0 or s0 >= g1:
                next_segs.append((s0, s1))
            else:
                if s0 < g0:
                    next_segs.append((s0, g0))
                if s1 > g1:
                    next_segs.append((g1, s1))
        segs = next_segs
    return [(a, b) for a, b in segs if b - a > 0.008]


class DmlBackgroundFader:
    """
    DirectML（torch-directml）で背景FX（ワープ＋色収差＋ブラー＋グロー）を計算する。

    HUD・スペクトラム・外枠合成は CPU のまま。背景FXだけを GPU に移すことで、
    720p で約 40ms/frame → 約 4ms/frame になる（RX 5700 実測）。

    注意:
      - torch-directml 0.2.5 では非対称な F.pad(..., mode="reflect") が
        形状とメモリ書き込み軸の不一致で画像を破壊するため、
        必ず対称 (p, p, p, p) のみ使用する。
      - F.grid_sample / torch.roll は DML 未対応のため、
        interpolate + 対称 reflect pad + 2x2 バイリニア補間で再現する。
    """

    def __init__(
        self,
        base_rgb: np.ndarray,
        size: int,
        intensity: float,
        fps: float = 24.0,
    ) -> None:
        import torch  # type: ignore
        import torch.nn.functional as F  # type: ignore
        import torch_directml  # type: ignore

        self.torch = torch
        self.F = F
        self.size = size
        self.intensity = intensity
        self.fps = float(fps)
        self.device = torch_directml.device(0)
        self.base = (
            torch.from_numpy(base_rgb)
            .permute(2, 0, 1)
            .unsqueeze(0)
            .float()
            .to(self.device)
        )
        self.smooth_kick = 0.0
        self._kernels: dict = {}

    def _reflect_pad_square(self, x, pad: int):
        """DirectML のバグを避けるため、必ず上下左右同量の対称 reflect パディングを行う。"""
        rem = int(pad)
        while rem > 0:
            step = min(rem, x.shape[2] - 1, x.shape[3] - 1)
            if step <= 0:
                break
            x = self.F.pad(x, (step, step, step, step), mode="reflect")
            rem -= step
        return x

    def _warp(self, x, zoom: float, dx: float, dy: float):
        s = self.size
        s2 = max(2, int(round(s * zoom)))
        scaled = (
            self.F.interpolate(
                x,
                size=(s2, s2),
                mode="bilinear",
                align_corners=False,
            )
            if s2 != s
            else x
        )
        need_pad = max(1, abs(s2 - s) // 2 + int(math.ceil(max(abs(dx), abs(dy)))) + 4)
        padded = self._reflect_pad_square(scaled, need_pad)
        actual_pad = (padded.shape[3] - s2) // 2
        # OpenCV warpAffine の順変換 (+dx は出力を右へ移動) と向きを揃えるため符号を反転
        xf = actual_pad + (s2 - s) * 0.5 - dx
        yf = actual_pad + (s2 - s) * 0.5 - dy
        max_x = max(0, padded.shape[3] - s)
        max_y = max(0, padded.shape[2] - s)
        xf = max(0.0, min(xf, float(max_x)))
        yf = max(0.0, min(yf, float(max_y)))
        x0 = int(math.floor(xf))
        y0 = int(math.floor(yf))
        fx = xf - x0
        fy = yf - y0
        x1 = min(x0 + 1, max_x)
        y1 = min(y0 + 1, max_y)
        p00 = padded[:, :, y0 : y0 + s, x0 : x0 + s]
        if fx < 1e-4 and fy < 1e-4:
            return p00
        p01 = padded[:, :, y0 : y0 + s, x1 : x1 + s]
        p10 = padded[:, :, y1 : y1 + s, x0 : x0 + s]
        p11 = padded[:, :, y1 : y1 + s, x1 : x1 + s]
        return (
            p00 * ((1.0 - fx) * (1.0 - fy))
            + p01 * (fx * (1.0 - fy))
            + p10 * ((1.0 - fx) * fy)
            + p11 * (fx * fy)
        )

    def _kernel(self, sigma: float, horiz: bool):
        key = (round(sigma, 2), horiz)
        if key in self._kernels:
            return self._kernels[key]
        rad = max(1, int(round(sigma * 4)))
        x = self.torch.arange(-rad, rad + 1, dtype=self.torch.float32)
        kernel = self.torch.exp(-(x * x) / (2.0 * sigma * sigma))
        kernel = kernel / kernel.sum()
        if horiz:
            kernel = kernel.view(1, 1, 1, -1).repeat(3, 1, 1, 1)
        else:
            kernel = kernel.view(1, 1, -1, 1).repeat(3, 1, 1, 1)
        kernel = kernel.to(self.device)
        self._kernels[key] = (kernel, rad)
        return self._kernels[key]

    def _blur(self, x, sx: float, sy: float):
        kx, rx = self._kernel(sx, True)
        ky, ry = self._kernel(sy, False)
        r = max(rx, ry)
        x = self._reflect_pad_square(x, r)
        dy_trim = r - ry
        dx_trim = r - rx
        if dy_trim > 0 or dx_trim > 0:
            h_end = x.shape[2] - dy_trim if dy_trim > 0 else x.shape[2]
            w_end = x.shape[3] - dx_trim if dx_trim > 0 else x.shape[3]
            x = x[:, :, dy_trim:h_end, dx_trim:w_end]
        x = x.contiguous()
        x = self.F.conv2d(x, kx, groups=3)
        x = self.F.conv2d(x, ky, groups=3)
        return x

    def apply(
        self,
        frame_idx: int,
        t: float,
        bass: float,
        rms: float,
        kick: float,
        section: float = 0.0,
    ) -> np.ndarray:
        torch = self.torch
        s = self.size
        inten = self.intensity

        if kick > self.smooth_kick:
            self.smooth_kick = kick
        else:
            rel = _scale_alpha(0.50, self.fps)
            self.smooth_kick = self.smooth_kick * (1.0 - rel) + kick * rel
        beat_pulse = float(np.clip(0.65 * self.smooth_kick + 0.35 * bass, 0.0, 1.25))
        fx_amount = float(
            np.clip(
                (
                    section * (0.30 + 0.78 * beat_pulse)
                    + 0.42 * self.smooth_kick * (0.20 + 0.80 * rms)
                )
                * inten,
                0.0,
                1.30,
            )
        )
        zoom = 1.0 + (0.005 * rms + 0.025 * fx_amount)
        dx = (
            0.0085 * fx_amount * math.sin(t * 10.8)
            + 0.0014 * math.sin(t * 1.2)
        ) * s
        dy = (
            0.0055 * fx_amount * math.cos(t * 8.7)
            + 0.0011 * math.cos(t * 1.0)
        ) * s

        with torch.no_grad():
            warped = self._warp(self.base, zoom, dx, dy)
            if fx_amount < 0.03:
                out = warped
            else:
                phase = t * 13.6
                amp = fx_amount * (0.72 + 0.58 * beat_pulse)
                shift_x = amp * s * (0.015 + 0.008 * math.sin(phase))
                shift_y = amp * s * (0.0055 * math.cos(phase * 1.3))
                scale_r = 1.0 + amp * 0.017
                scale_b = 1.0 - amp * 0.015

                r_shift = self._warp(warped[:, 0:1], scale_r, -shift_x, -shift_y)
                b_shift = self._warp(warped[:, 2:3], scale_b, shift_x, shift_y)
                ca_mix = float(
                    np.clip(fx_amount * (0.62 + 0.36 * beat_pulse), 0.0, 0.92)
                )
                r_out = warped[:, 0:1] * (1.0 - ca_mix) + r_shift * ca_mix
                b_out = warped[:, 2:3] * (1.0 - ca_mix) + b_shift * ca_mix
                ca_img = torch.cat([r_out, warped[:, 1:2], b_out], dim=1)

                sigma = float(np.clip(0.8 + amp * (s * 0.0052), 0.8, 7.0))
                soft_blur = self._blur(ca_img, sigma * 1.45, sigma * 0.80)
                blur_alpha = float(
                    np.clip(fx_amount * (0.24 + 0.24 * beat_pulse), 0.0, 0.46)
                )
                out = ca_img * (1.0 - blur_alpha) + soft_blur * blur_alpha

                glow_alpha = float(
                    np.clip(fx_amount * (0.10 + 0.12 * beat_pulse), 0.0, 0.22)
                )
                if glow_alpha > 0.01:
                    screen_glow = 255.0 - (
                        (255.0 - out) * (255.0 - soft_blur) / 255.0
                    )
                    out = out * (1.0 - glow_alpha) + screen_glow * glow_alpha

            out = out.clamp(0, 255).to(torch.uint8)
            return out.squeeze(0).permute(1, 2, 0).contiguous().cpu().numpy()


def create_background_backend(
    device: str,
    base_rgb: np.ndarray,
    size: int,
    intensity: float,
    fps: float = 24.0,
) -> Optional[DmlBackgroundFader]:
    """--device の指定に応じて DirectML バックエンドを生成する。"""
    mode = (device or "cpu").lower()
    if mode not in ("auto", "gpu", "cuda", "directml"):
        return None
    try:
        backend = DmlBackgroundFader(base_rgb, size, intensity, fps=fps)
        print("[visualizer] DirectML background FX: enabled", file=sys.stderr)
        return backend
    except Exception as exc:
        if mode in ("gpu", "cuda", "directml"):
            raise VisualizerError(
                "E_GPU_UNAVAILABLE",
                f"DirectMLを初期化できませんでした: {exc}",
            ) from exc
        print(
            f"[visualizer] DirectML unavailable; falling back to CPU: {exc}",
            file=sys.stderr,
        )
        return None


class VisualizerRenderer:
    """v5レンダラー: 左上・右下プロシージャル多形状コーナーオブジェクト・固定ギャップ往復伸縮バー・プリズム色収差対応。"""

    def __init__(
        self,
        base_image: np.ndarray,
        size: int,
        intensity: float = 1.0,
        seed: int = 42,
        theme_override: Optional[Tuple[int, int, int]] = None,
        device: str = "cpu",
        fps: float = 24.0,
    ):
        self.size = size
        self.s = float(size)
        self.intensity = intensity
        self.fps = float(fps)
        self._device_mode = (device or "cpu").lower()
        self.rng = np.random.default_rng(seed)
        ensure_cv2()

        auto_theme, auto_dark = extract_theme_colors(base_image, rng=self.rng)
        self.theme_rgb = theme_override if theme_override is not None else auto_theme
        self.dark_rgb = auto_dark

        self.base_clean = base_image
        self.base_mosaic = build_regional_mosaic_layer(base_image, self.rng)
        self._dml_bg = create_background_backend(
            device=device,
            base_rgb=self.base_mosaic,
            size=size,
            intensity=intensity,
            fps=self.fps,
        )
        self.frame_rgb, self.frame_alpha = build_outer_frame_overlay(size, self.theme_rgb, self.dark_rgb)
        self.layout = generate_hud_layout(self.rng)

        self.tr_dots = [
            (self.layout.l_frame_x + 0.055 + ix * 0.082, 0.085 + iy * 0.058)
            for iy in range(3)
            for ix in range(5)
            if (self.layout.l_frame_x + 0.055 + ix * 0.082) < 0.93
        ]
        self.bl_dots = [
            (0.055 + ix * 0.078, 0.720 + iy * 0.056)
            for iy in range(4)
            for ix in range(3)
        ]
        self.dot_state_tr = np.zeros(len(self.tr_dots), dtype=bool)
        self.dot_state_bl = np.zeros(len(self.bl_dots), dtype=bool)
        self.last_dot_update = -999
        self.last_dot_update_t: float = -999.0

        self.smooth_kick: float = 0.0
        self.smooth_l_frame: float = 0.0

    def _px(self, norm: float) -> int:
        return int(round(norm * self.s))

    def _draw_shadowed_rect(
        self,
        canvas: np.ndarray,
        x0: int,
        y0: int,
        x1: int,
        y1: int,
        color: Tuple[int, int, int],
        shadow_alpha: float = 0.14,
    ) -> None:
        """背後にごく薄いドロップシャドウを敷いてからシャープな矩形を描画する。"""
        s = self.size
        if x1 <= x0 or y1 <= y0:
            return
        if shadow_alpha > 0.0:
            sh_off = max(2, int(round(s * 0.0045)))
            sx0 = max(0, x0 + sh_off)
            sy0 = max(0, y0 + sh_off)
            sx1 = min(s, x1 + sh_off)
            sy1 = min(s, y1 + sh_off)
            if sx1 > sx0 and sy1 > sy0:
                roi = canvas[sy0:sy1, sx0:sx1].astype(np.float32)
                sh_col = np.array(self.dark_rgb, dtype=np.float32)
                canvas[sy0:sy1, sx0:sx1] = np.clip(
                    roi * (1.0 - shadow_alpha) + sh_col * shadow_alpha, 0, 255
                ).astype(np.uint8)
        cv2.rectangle(canvas, (x0, y0), (x1, y1), color, -1)

    def _draw_corner_cluster(
        self,
        canvas: np.ndarray,
        cluster: CornerCluster,
        t: float,
        bass: float,
        mid: float,
        high: float,
        kick: float,
        snap_x: int,
        snap_y: int,
    ) -> None:
        """プロシージャルなコーナー多ブロッククラスタを描画する（各ブロックがピボット基準で独立伸縮）。"""
        bands = {"bass": bass, "mid": mid, "high": high}
        inten = self.intensity
        c = self.theme_rgb

        base_ax = self._px(cluster.anchor_x) + snap_x
        base_ay = self._px(cluster.anchor_y) + snap_y

        rects: List[Tuple[int, int, int, int]] = []
        for blk in cluster.blocks:
            ex = bands.get(blk.channel_x, bass)
            ey = bands.get(blk.channel_y, bass)
            lfo_x = math.sin(t * blk.lfo_freq + blk.lfo_phase)
            lfo_y = math.cos(t * blk.lfo_freq * 1.12 + blk.lfo_phase)

            scale_x = float(np.clip(1.0 + (blk.amp_x * ex + 0.16 * kick) * inten + 0.09 * lfo_x, 0.82, 1.52))
            scale_y = float(np.clip(1.0 + (blk.amp_y * ey + 0.16 * kick) * inten + 0.09 * lfo_y, 0.82, 1.52))

            bw0 = self._px(blk.w)
            bh0 = self._px(blk.h)
            bw = max(4, int(round(bw0 * scale_x)))
            bh = max(4, int(round(bh0 * scale_y)))

            slide_px_x = int(round(math.sin(t * blk.lfo_freq + blk.lfo_phase) * blk.slide_x * self.s))
            slide_px_y = int(round(math.cos(t * blk.lfo_freq + blk.lfo_phase) * blk.slide_y * self.s))

            orig_x0 = base_ax + self._px(blk.dx) + slide_px_x
            orig_y0 = base_ay + self._px(blk.dy) + slide_px_y

            x0 = int(round(orig_x0 + (bw0 - bw) * blk.pivot_x))
            y0 = int(round(orig_y0 + (bh0 - bh) * blk.pivot_y))
            rects.append((x0, y0, x0 + bw, y0 + bh))

        # まず薄い影をまとめて敷き、その上からフラットなテーマ色を重ねることで
        # 隣接ブロック同士の継ぎ目に影が出ない一体感のあるポリオミノ表現にする
        s = self.size
        sh_off = max(2, int(round(s * 0.0045)))
        sh_alpha = 0.14
        sh_mask = np.zeros((s, s), dtype=bool)
        for x0, y0, x1, y1 in rects:
            sx0, sy0 = max(0, x0 + sh_off), max(0, y0 + sh_off)
            sx1, sy1 = min(s, x1 + sh_off), min(s, y1 + sh_off)
            if sx1 > sx0 and sy1 > sy0:
                sh_mask[sy0:sy1, sx0:sx1] = True
        if sh_mask.any():
            sh_col = np.array(self.dark_rgb, dtype=np.float32)
            canvas_f = canvas[sh_mask].astype(np.float32)
            canvas[sh_mask] = np.clip(
                canvas_f * (1.0 - sh_alpha) + sh_col * sh_alpha, 0, 255
            ).astype(np.uint8)

        for x0, y0, x1, y1 in rects:
            cv2.rectangle(canvas, (x0, y0), (x1, y1), c, -1)

    def _apply_smooth_chromatic_fade(
        self, img: np.ndarray, fx_amount: float, beat_pulse: float, t: float, frame_idx: int
    ) -> np.ndarray:
        """
        スライス・グリッチを使わず、本家寄りの「ビートに活発に脈打つRGB色収差＋ソフトブラー／残像」を
        セクション連動フェードとビート応答に応じて滑らかに合成する。
        """
        if fx_amount < 0.03:
            return img

        s = self.size
        cx, cy = s * 0.5, s * 0.5
        f = img.astype(np.float32)

        # ビートと位相に連動してR/Bの色分離方向と幅が活発に脈打つ（輪郭は千切らず連続）
        phase = t * 13.6
        amp = fx_amount * (0.72 + 0.58 * beat_pulse)
        shift_x = amp * s * (0.015 + 0.008 * math.sin(phase))
        shift_y = amp * s * (0.0055 * math.cos(phase * 1.3))
        scale_r = 1.0 + amp * 0.017
        scale_b = 1.0 - amp * 0.015

        M_r = np.array(
            [
                [scale_r, 0.0, (1.0 - scale_r) * cx - shift_x],
                [0.0, scale_r, (1.0 - scale_r) * cy - shift_y],
            ],
            dtype=np.float32,
        )
        M_b = np.array(
            [
                [scale_b, 0.0, (1.0 - scale_b) * cx + shift_x],
                [0.0, scale_b, (1.0 - scale_b) * cy + shift_y],
            ],
            dtype=np.float32,
        )

        r_shift = cv2.warpAffine(f[:, :, 0], M_r, (s, s), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT_101)
        g_orig = f[:, :, 1]
        b_shift = cv2.warpAffine(f[:, :, 2], M_b, (s, s), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT_101)

        # ビート強拍で色分離と残像感がしっかり強まる
        ca_mix = float(np.clip(fx_amount * (0.62 + 0.36 * beat_pulse), 0.0, 0.92))
        r_out = f[:, :, 0] * (1.0 - ca_mix) + r_shift * ca_mix
        b_out = f[:, :, 2] * (1.0 - ca_mix) + b_shift * ca_mix
        ca_img = np.stack([r_out, g_orig, b_out], axis=2)

        # ビートに追従して滲み幅が呼吸するソフトブラー
        sigma = float(np.clip(0.8 + amp * (s * 0.0052), 0.8, 7.0))
        soft_blur = cv2.GaussianBlur(ca_img, (0, 0), sigmaX=sigma * 1.45, sigmaY=sigma * 0.80)
        blur_alpha = float(np.clip(fx_amount * (0.24 + 0.24 * beat_pulse), 0.0, 0.46))
        out = ca_img * (1.0 - blur_alpha) + soft_blur * blur_alpha

        # 高輝度部のドリーミーなハロー（ビートでわずかに閃く）
        glow_alpha = float(np.clip(fx_amount * (0.10 + 0.12 * beat_pulse), 0.0, 0.22))
        if glow_alpha > 0.01:
            screen_glow = 255.0 - ((255.0 - out) * (255.0 - soft_blur) / 255.0)
            out = out * (1.0 - glow_alpha) + screen_glow * glow_alpha

        return np.clip(out, 0, 255).astype(np.uint8)

    def _apply_background_fx(
        self,
        frame_idx: int,
        t: float,
        bass: float,
        rms: float,
        kick: float,
        section: float = 0.0,
    ) -> np.ndarray:
        """背景の選択的モザイク、ビートに活発に脈打つ揺れ、セクション連動のなめらかな色収差＋ブラーを適用。"""
        if self._dml_bg is not None:
            try:
                return self._dml_bg.apply(frame_idx, t, bass, rms, kick, section)
            except Exception as exc:
                if self._device_mode in ("gpu", "cuda", "directml"):
                    raise VisualizerError(
                        "E_GPU_UNAVAILABLE",
                        f"DirectML実行中にエラーが発生しました: {exc}",
                    ) from exc
                print(
                    f"[visualizer] DirectML runtime error; falling back to CPU: {exc}",
                    file=sys.stderr,
                )
                self.smooth_kick = float(
                    getattr(self._dml_bg, "smooth_kick", self.smooth_kick)
                )
                self._dml_bg = None

        s = self.size
        inten = self.intensity
        img = self.base_mosaic

        # 立ち上がりは即応させ、リリースのみ滑らかに減衰させてビート遅れを防ぐ
        if kick > self.smooth_kick:
            self.smooth_kick = kick
        else:
            rel = _scale_alpha(0.50, self.fps)
            self.smooth_kick = self.smooth_kick * (1.0 - rel) + kick * rel
        beat_pulse = float(np.clip(0.65 * self.smooth_kick + 0.35 * bass, 0.0, 1.25))

        # 静かなパートは0付近でクリア、Bメロはビートで脈打ち、サビは持続＋大きく呼吸
        fx_amount = float(
            np.clip(
                (section * (0.30 + 0.78 * beat_pulse) + 0.42 * self.smooth_kick * (0.20 + 0.80 * rms)) * inten,
                0.0,
                1.30,
            )
        )

        # ビート直結のズームと有機的な揺れ（輪郭を切らずに活発な動きを作る）
        zoom = 1.0 + (0.005 * rms + 0.025 * fx_amount)
        dx = (0.0085 * fx_amount * math.sin(t * 10.8) + 0.0014 * math.sin(t * 1.2)) * s
        dy = (0.0055 * fx_amount * math.cos(t * 8.7) + 0.0011 * math.cos(t * 1.0)) * s

        cx, cy = s * 0.5, s * 0.5
        M = np.array(
            [
                [zoom, 0.0, (1.0 - zoom) * cx + dx],
                [0.0, zoom, (1.0 - zoom) * cy + dy],
            ],
            dtype=np.float32,
        )
        warped = cv2.warpAffine(
            img, M, (s, s), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT_101
        )

        warped = self._apply_smooth_chromatic_fade(warped, fx_amount, beat_pulse, t, frame_idx)
        return warped

    def _draw_geometric_hud(
        self,
        img: np.ndarray,
        frame_idx: int,
        t: float,
        bass: float,
        mid: float,
        high: float,
        rms: float,
        kick: float,
    ) -> np.ndarray:
        """
        v5 幾何学HUD:
          - 3列の縦バーは固定の水平ギャップ帯をまたぎながら定位置でゆっくり往復伸縮・収縮する
          - 左上・右下コーナーはシードごとに形状が異なるプロシージャル多ブロックオブジェクト
          - 左細線レール・右上L字枠も独立サイクル＋音響連動でスライド
        """
        canvas = img.copy()
        s = self.size
        c = self.theme_rgb
        lay = self.layout
        inten = self.intensity

        snap_x = int(round(kick * s * 0.014 * inten))
        snap_y = int(round(kick * s * 0.008 * inten))
        line_w = max(1, self._px(0.0036))

        # --- 1. 細い縦レール（1〜2本、それぞれ独立サイクル＋ビート連動スライド） ---
        rail_xs: List[int] = []
        for rail in lay.rails:
            rail_shift = (
                math.sin(t * rail.osc_freq + rail.osc_phase) * rail.osc_amp
                + kick * 0.011 * inten * rail.kick_dir
            ) * s
            rx = int(round(self._px(rail.x_norm) + rail_shift))
            rx = max(self._px(0.06), min(self._px(0.94), rx))
            rail_xs.append(rx)
            cv2.line(canvas, (rx, self._px(0.036)), (rx, self._px(0.964)), c, line_w)

        # --- 2. 右上：固定ベースサイズの細いL字フレーム＋上辺タブ（音連動で右上対角方向へ伸縮） ---
        lf_target = float(np.clip(0.50 * mid + 0.35 * high + 0.15 * rms + 0.25 * kick, 0.0, 1.0))
        if lf_target > self.smooth_l_frame:
            lf_alpha = _scale_alpha(0.95, self.fps)
        else:
            lf_alpha = _scale_alpha(0.30, self.fps)
        self.smooth_l_frame = lf_alpha * lf_target + (1.0 - lf_alpha) * self.smooth_l_frame
        lf_delta = float(np.clip(self.smooth_l_frame * 0.025 * inten, 0.0, 0.032))
        lf_x = self._px(lay.l_frame_x + lf_delta)
        lf_y = self._px(lay.l_frame_y - lf_delta)
        cv2.line(canvas, (lf_x, self._px(0.036)), (lf_x, lf_y), c, line_w)
        cv2.line(canvas, (lf_x, lf_y), (self._px(0.964), lf_y), c, line_w)
        if lay.top_tab_w > 0.0:
            tab_px = self._px(lay.top_tab_w)
            tx0, tx1 = lf_x, lf_x + tab_px
            cv2.rectangle(canvas, (tx0, self._px(0.034)), (tx1, self._px(0.066)), c, -1)

        # --- 3. 縦バー群（2〜4本）：固定ギャップ帯をまたいだその場での伸縮・収縮 ---
        for col in lay.columns:
            wave = math.sin(2.0 * math.pi * t / col.period + col.phase)
            audio_push = (bass * 0.018 + kick * 0.012) * inten

            if col.mode == "breathe":
                y0n = col.base_y0 - (wave * col.amp * 0.75 + audio_push)
                y1n = col.base_y1 + (wave * col.amp + audio_push)
            else:
                shift = wave * col.amp + audio_push * 0.5
                y0n = col.base_y0 + shift
                y1n = col.base_y1 + shift

            y0n = float(np.clip(y0n, 0.04, 0.95))
            y1n = float(np.clip(y1n, y0n + 0.02, 0.96))

            tw = max(3, self._px(col.width_norm))
            if col.attach_rail_idx is not None and col.attach_rail_idx < len(rail_xs):
                rx = rail_xs[col.attach_rail_idx]
                gap_px = max(3, self._px(col.attach_gap))
                tx = (rx - tw - gap_px) if col.attach_side < 0 else (rx + gap_px)
            else:
                tx = int(round(self._px(col.x_norm) + snap_x * col.snap_dir))

            for seg_y0, seg_y1 in subtract_intervals(y0n, y1n, lay.gap_bands):
                self._draw_shadowed_rect(canvas, tx, self._px(seg_y0), tx + tw, self._px(seg_y1), c, 0.14)

        # --- 3b. 横アクセントバー（1〜2本、位置・サイズ・連動帯域をランダム化） ---
        bands = {"bass": bass, "mid": mid, "high": high}
        for hb in lay.h_bars:
            eb = bands.get(hb.channel, high)
            hb_x = int(round(self._px(hb.x_norm) + math.sin(t * hb.osc_freq + hb.osc_phase) * s * hb.osc_amp + snap_x * 0.35))
            hb_y = self._px(hb.y_norm)
            hb_w = max(8, int(round(self._px(hb.w_norm) * (0.90 + 0.35 * eb * inten))))
            hb_h = max(3, self._px(hb.h_norm))
            self._draw_shadowed_rect(canvas, hb_x, hb_y, hb_x + hb_w, hb_y + hb_h, c, 0.14)

        # --- 4. 左上コーナー：プロシージャル多形状ポリオミノクラスタ ---
        self._draw_corner_cluster(
            canvas, lay.tl_cluster, t, bass, mid, high, kick,
            snap_x=int(round(snap_x * 0.40)),
            snap_y=int(round(snap_y * 0.40)),
        )

        # --- 5. 右下コーナー：プロシージャル多形状ポリオミノクラスタ ---
        self._draw_corner_cluster(
            canvas, lay.br_cluster, t, bass, mid, high, kick,
            snap_x=-int(round(snap_x * 0.35)),
            snap_y=-int(round(snap_y * 0.35)),
        )

        # --- 6. ビート連動の点滅ドットマトリクス（右上＆左下） ---
        if kick > 0.22 or rms > 0.42:
            if (t - self.last_dot_update_t) >= (3.0 / 24.0 - 1e-6) or kick > 0.55:
                self.last_dot_update_t = t
                self.last_dot_update = frame_idx
                prob = float(np.clip(0.16 + kick * 0.55 + rms * 0.20, 0.0, 0.80))
                self.dot_state_tr = self.rng.random(len(self.tr_dots)) < prob
                self.dot_state_bl = self.rng.random(len(self.bl_dots)) < prob

            dot_r = max(1, self._px(0.0044))
            for active, (dxn, dyn) in zip(self.dot_state_tr, self.tr_dots):
                if active:
                    cv2.circle(canvas, (self._px(dxn), self._px(dyn)), dot_r, c, -1, cv2.LINE_AA)
            for active, (dxn, dyn) in zip(self.dot_state_bl, self.bl_dots):
                if active:
                    cv2.circle(canvas, (self._px(dxn), self._px(dyn)), dot_r, c, -1, cv2.LINE_AA)

        return canvas

    def _draw_spectrum_bars(self, img: np.ndarray, spec: np.ndarray) -> np.ndarray:
        """黒縁なしの洗練された64本対称スペクトラムバー（テーマカラー単色）を描画する。"""
        canvas = img.copy()
        s = self.size
        n_bars = len(spec)

        x_start = s * 0.085
        x_end = s * 0.915
        span = x_end - x_start
        pitch = span / n_bars
        bar_w = max(2, int(round(pitch * 0.56)))
        cy = s * 0.500
        min_half_h = max(1.5, s * 0.004)
        max_half_h = s * 0.135

        for i in range(n_bars):
            val = float(spec[i])
            if val < 0.015:
                continue
            half_h = min_half_h + val * (max_half_h - min_half_h)
            cx = x_start + (i + 0.5) * pitch
            x0 = int(round(cx - bar_w * 0.5))
            x1 = x0 + bar_w - 1
            y0 = int(round(cy - half_h))
            y1 = int(round(cy + half_h))
            cv2.rectangle(canvas, (x0, y0), (x1, y1), self.theme_rgb, -1)

        return canvas

    def render_frame(
        self,
        frame_idx: int,
        t: float,
        spec: np.ndarray,
        bass: float,
        mid: float,
        high: float,
        rms: float,
        kick: float,
        section: float = 0.0,
    ) -> np.ndarray:
        """全レイヤーを合成して1フレーム (RGB uint8) を生成する。"""
        frame = self._apply_background_fx(frame_idx, t, bass, rms, kick, section=section)
        frame = self._draw_geometric_hud(frame, frame_idx, t, bass, mid, high, rms, kick)
        frame = self._draw_spectrum_bars(frame, spec)
        # 外枠はアルファが 0 のピクセルが多いので、必要なピクセルだけ合成する
        if not hasattr(self, "_frame_mask"):
            self._frame_mask = self.frame_alpha[:, :, 0] > 0.002
            self._frame_alpha_vals = self.frame_alpha[self._frame_mask]
            self._frame_rgb_vals = self.frame_rgb[self._frame_mask]
        comp = frame.copy()
        mask = self._frame_mask
        alpha = self._frame_alpha_vals
        comp[mask] = np.clip(
            frame[mask].astype(np.float32) * (1.0 - alpha)
            + self._frame_rgb_vals * alpha,
            0,
            255,
        ).astype(np.uint8)
        return comp


# =============================================================================
# Video Encoding Pipeline
# =============================================================================

def parse_hex_color(hex_str: Optional[str]) -> Optional[Tuple[int, int, int]]:
    if not hex_str:
        return None
    h = hex_str.lstrip("#")
    if len(h) != 6:
        raise ValueError(f"不正なカラーコードです: {hex_str} (例: #FFFFFF)")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


def render_visualizer_video(
    image_path: str,
    audio_path: str,
    output_path: str,
    size: int = 720,
    fps: float = 24.0,
    start_sec: float = 0.0,
    duration_sec: Optional[float] = None,
    intensity: float = 1.0,
    crf: int = 18,
    seed: Optional[int] = None,
    crop_x: float = 0.5,
    crop_y: float = 0.5,
    crop_scale: float = 1.0,
    theme_hex: Optional[str] = None,
    device: str = "auto",
    reporter: Optional[ProgressReporter] = None,
    ffmpeg_path: Optional[str] = None,
    cancel_file: Optional[str] = None,
    meta_title: Optional[str] = None,
    meta_artist: Optional[str] = None,
) -> None:
    """画像と音声（または動画）からビジュアライザーMP4を生成する。"""
    reporter = reporter or ProgressReporter(json_mode=False)
    ensure_cv2()
    ffmpeg = ffmpeg_path or resolve_ffmpeg()

    actual_seed = seed if seed is not None else secrets.randbelow(1_000_000)

    reporter.phase("prepare", f"[1/3] 画像読み込み中: {image_path} ({size}x{size})")
    base_img = load_square_image(
        image_path,
        size,
        crop_x=crop_x,
        crop_y=crop_y,
        crop_scale=crop_scale,
    )

    reporter.phase("analyze", f"[2/3] 音声解析中: {audio_path}")
    feats = analyze_audio(
        audio_path,
        fps=fps,
        n_bars=64,
        start_sec=start_sec,
        duration_sec=duration_sec,
        ffmpeg_path=ffmpeg,
    )
    reporter.log(
        f"      長さ: {feats.duration:.2f}秒 / 総フレーム数: {feats.n_frames} ({fps} fps)"
    )

    renderer = VisualizerRenderer(
        base_img,
        size=size,
        intensity=intensity,
        seed=actual_seed,
        theme_override=parse_hex_color(theme_hex),
        device=device,
        fps=fps,
    )
    reporter.log(
        f"      使用シード: {actual_seed} / "
        f"左上: {renderer.layout.tl_cluster.style_name} / "
        f"右下: {renderer.layout.br_cluster.style_name} / "
        f"レール: {len(renderer.layout.rails)}本 / 縦バー: {len(renderer.layout.columns)}本"
    )
    reporter.log(
        f"      自動テーマ色 RGB: {renderer.theme_rgb} / 暗色アクセント: {renderer.dark_rgb}"
    )
    reporter.log(
        "      背景バックエンド: "
        + ("DirectML" if renderer._dml_bg is not None else "CPU")
    )
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)

    cmd = [
        ffmpeg, "-y", "-v", "error",
        "-f", "rawvideo",
        "-vcodec", "rawvideo",
        "-pix_fmt", "rgb24",
        "-s", f"{size}x{size}",
        "-r", f"{fps}",
        "-i", "pipe:0",
    ]
    if start_sec > 0:
        cmd += ["-ss", f"{start_sec:.3f}"]
    cmd += ["-i", audio_path]
    if duration_sec is not None and duration_sec > 0:
        cmd += ["-t", f"{duration_sec:.3f}"]

    if meta_title:
        cmd += ["-metadata", f"title={meta_title}"]
    if meta_artist:
        cmd += ["-metadata", f"artist={meta_artist}"]
    cmd += ["-metadata", f"comment=Generated by BadWave Visualizer / seed={actual_seed}"]

    cmd += [
        "-map", "0:v:0",
        "-map", "1:a:0",
        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", str(crf),
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-b:a", "192k",
        "-shortest",
        "-movflags", "+faststart",
        output_path,
    ]

    reporter.phase("render", f"[3/3] 動画レンダリング中: {output_path}")
    try:
        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    except FileNotFoundError as exc:
        raise VisualizerError(
            "E_FFMPEG_NOT_FOUND",
            f"ffmpegを起動できませんでした: {ffmpeg}",
        ) from exc
    assert proc.stdin is not None

    # 長尺エンコード時に ffmpeg の stderr パイプが詰まってデッドロックしないよう別スレッドで回収する
    stderr_chunks: List[bytes] = []
    stderr_bytes = 0
    max_stderr_bytes = 32_768

    def _drain_stderr() -> None:
        nonlocal stderr_bytes
        if proc.stderr is None:
            return
        try:
            while True:
                chunk = proc.stderr.read(4096)
                if not chunk:
                    break
                stderr_chunks.append(chunk)
                stderr_bytes += len(chunk)
                while stderr_bytes > max_stderr_bytes and len(stderr_chunks) > 1:
                    removed = stderr_chunks.pop(0)
                    stderr_bytes -= len(removed)
        except Exception:
            pass

    stderr_thread = threading.Thread(target=_drain_stderr, daemon=True)
    stderr_thread.start()

    try:
        for i in range(feats.n_frames):
            if cancel_file and os.path.exists(cancel_file):
                raise VisualizerError("E_CANCELED", "生成をキャンセルしました。")
            t = i / fps
            frame = renderer.render_frame(
                frame_idx=i,
                t=t,
                spec=feats.spectrum[i],
                bass=float(feats.bass[i]),
                mid=float(feats.mid[i]),
                high=float(feats.high[i]),
                rms=float(feats.rms[i]),
                kick=float(feats.kick[i]),
                section=float(feats.section[i]),
            )
            proc.stdin.write(frame.tobytes())
            reporter.progress("render", i + 1, feats.n_frames, force=(i + 1) == feats.n_frames)
    except VisualizerError:
        try:
            proc.stdin.close()
        except Exception:
            pass
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        stderr_thread.join(timeout=2)
        if os.path.exists(output_path):
            try:
                os.remove(output_path)
            except OSError:
                pass
        raise
    except (BrokenPipeError, OSError) as exc:
        try:
            proc.stdin.close()
        except Exception:
            pass
        try:
            proc.terminate()
        except Exception:
            pass
        stderr_thread.join(timeout=2)
        if os.path.exists(output_path):
            try:
                os.remove(output_path)
            except OSError:
                pass
        raise VisualizerError(
            "E_VIDEO_ENCODE",
            f"エンコード中にエラーが発生しました: {exc}",
        ) from exc
    finally:
        try:
            proc.stdin.close()
        except Exception:
            pass

    reporter.phase("encode", "動画を仕上げ中...")
    ret = proc.wait()
    stderr_thread.join(timeout=5)
    stderr_out = b"".join(stderr_chunks).decode("utf-8", errors="replace")
    if ret != 0:
        if os.path.exists(output_path):
            try:
                os.remove(output_path)
            except OSError:
                pass
        raise VisualizerError(
            "E_VIDEO_ENCODE",
            f"ffmpegエンコード中にエラーが発生しました:\n{stderr_out}",
        )

    reporter.done(output_path, actual_seed)
    reporter.log(f"完了しました: {output_path}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="画像と音声（または動画）から幾何学オーディオビジュアライザー動画を生成します。"
    )
    parser.add_argument("-i", "--image", required=True, help="背景に使用する画像ファイルのパス")
    parser.add_argument(
        "-a", "--audio", required=True, help="音声ファイルまたは動画ファイル（音声を自動抽出）のパス"
    )
    parser.add_argument("-o", "--output", default="visualizer_output.mp4", help="出力MP4ファイルのパス")
    parser.add_argument("--size", type=int, default=720, help="出力解像度（正方形の1辺ピクセル数、デフォルト: 720）")
    parser.add_argument("--fps", type=float, default=24.0, help="フレームレート（デフォルト: 24.0）")
    parser.add_argument("--start", type=float, default=0.0, help="開始位置（秒）")
    parser.add_argument("--duration", type=float, default=None, help="書き出し長さ（秒、省略時は全編）")
    parser.add_argument("--intensity", type=float, default=1.0, help="エフェクト強度倍率（デフォルト: 1.0）")
    parser.add_argument("--crf", type=int, default=18, help="H.264品質 CRF値（デフォルト: 18）")
    parser.add_argument(
        "--seed",
        type=int,
        default=None,
        help="HUDレイアウト＆コーナー形状・グリッチ用シード（省略時は実行ごとにランダム生成）",
    )
    parser.add_argument("--crop-x", type=float, default=0.5, help="横長画像のトリミング横位置 (0.0=左, 0.5=中央, 1.0=右)")
    parser.add_argument("--crop-y", type=float, default=0.5, help="縦長画像のトリミング縦位置 (0.0=上, 0.5=中央, 1.0=下)")
    parser.add_argument("--crop-scale", type=float, default=1.0, help="クロップのズーム (0.05..1.0、1.0=最大正方形)")
    parser.add_argument("--theme-color", default=None, help="枠・HUDの色を手動指定（例: #F7F5F1、省略時は画像から自動抽出）")
    parser.add_argument(
        "--device",
        choices=["auto", "cpu", "gpu"],
        default="auto",
        help="描画バックエンド（auto: DirectML が使えれば GPU、失敗時は CPU）",
    )
    parser.add_argument("--json-progress", action="store_true", help="進捗を NDJSON で stdout に出す")
    parser.add_argument("--quiet", action="store_true", help="人間向けログを抑制する")
    parser.add_argument("--ffmpeg", default=None, help="ffmpeg の明示パス")
    parser.add_argument("--cancel-file", default=None, help="このファイルが存在したら生成を中止する")
    parser.add_argument("--meta-title", default=None, help="MP4 の title メタデータ")
    parser.add_argument("--meta-artist", default=None, help="MP4 の artist メタデータ")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass

    reporter = ProgressReporter(json_mode=args.json_progress, quiet=args.quiet)
    try:
        render_visualizer_video(
            image_path=args.image,
            audio_path=args.audio,
            output_path=args.output,
            size=args.size,
            fps=args.fps,
            start_sec=args.start,
            duration_sec=args.duration,
            intensity=args.intensity,
            crf=args.crf,
            seed=args.seed,
            crop_x=args.crop_x,
            crop_y=args.crop_y,
            crop_scale=args.crop_scale,
            theme_hex=args.theme_color,
            device=args.device,
            reporter=reporter,
            ffmpeg_path=args.ffmpeg,
            cancel_file=args.cancel_file,
            meta_title=args.meta_title,
            meta_artist=args.meta_artist,
        )
    except VisualizerError as exc:
        reporter.error(exc.code, exc.message)
        print(f"エラー: {exc.message}", file=sys.stderr)
        sys.exit(1)
    except Exception as exc:
        reporter.error("E_INTERNAL", str(exc))
        print(f"エラー: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
