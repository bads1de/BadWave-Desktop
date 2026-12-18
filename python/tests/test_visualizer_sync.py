"""
music_visualizer.py のビート同期遅延・FPS 非依存化・エッジケースのテスト。
"""

import math
import os
import shutil
import sys
import tempfile
import unittest
import wave

import numpy as np

# python/ を import パスに追加
PYTHON_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PYTHON_DIR)

import music_visualizer  # noqa: E402


def _write_wav(path: str, samples: np.ndarray, sample_rate: int = 48000) -> None:
    pcm = np.clip(samples * 32767.0, -32768.0, 32767.0).astype(np.int16)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm.tobytes())


def _generate_beat_track(
    duration_sec: float = 8.0,
    bpm: float = 128.0,
    sample_rate: int = 48000,
) -> tuple[np.ndarray, np.ndarray]:
    """128 BPM のキックとドロップ和音を含むテスト音声およびビート時刻一覧を生成する。"""
    n = int(round(duration_sec * sample_rate))
    t = np.arange(n, dtype=np.float32) / float(sample_rate)
    pcm = np.zeros(n, dtype=np.float32)
    interval = 60.0 / bpm
    beats = np.arange(0.5, duration_sec - 0.3, interval, dtype=np.float64)

    for idx_b, bt in enumerate(beats):
        i0 = int(round(bt * sample_rate))
        blen = min(int(0.18 * sample_rate), n - i0)
        if blen <= 0:
            continue
        tt = np.arange(blen, dtype=np.float32) / float(sample_rate)
        amp = 0.35 if bt < 4.5 else 0.90
        freq_env = 50.0 + 80.0 * np.exp(-tt / 0.025)
        phase = 2.0 * np.pi * np.cumsum(freq_env) / float(sample_rate)
        kick_sig = np.sin(phase) * np.exp(-tt / 0.065) * amp
        hat_sig = (
            np.sin(2.0 * np.pi * 6500.0 * tt) * np.exp(-tt / 0.020) * 0.25 * amp
            if (idx_b % 2 == 1)
            else 0.0
        )
        pcm[i0 : i0 + blen] += kick_sig + hat_sig

    drop_mask = t >= 4.5
    pcm[drop_mask] += (
        0.18 * np.sin(2.0 * np.pi * 440.0 * t[drop_mask])
        + 0.12 * np.sin(2.0 * np.pi * 880.0 * t[drop_mask])
    )
    return pcm, beats


def _mean_peak_error_ms(sig: np.ndarray, fps: float, beats: np.ndarray) -> float:
    errors_ms = []
    for bt in beats:
        i0 = max(0, int(math.floor((bt - 0.12) * fps)))
        i1 = min(len(sig), int(math.ceil((bt + 0.15) * fps)))
        if i1 <= i0:
            continue
        pk_i = i0 + int(np.argmax(sig[i0:i1]))
        errors_ms.append((pk_i / fps - bt) * 1000.0)
    return float(np.mean(errors_ms))


def _mean_hit_jump_error_ms(
    sig: np.ndarray, fps: float, beats: np.ndarray
) -> tuple[float, int]:
    """フレーム間の立ち上がり（視覚的ヒット）時刻のズレ平均と音より前のフライング回数を返す。"""
    jump = np.maximum(0.0, np.diff(sig, prepend=sig[0]))
    errors_ms = []
    premature = 0
    for bt in beats:
        i0 = max(0, int(math.floor((bt - 0.12) * fps)))
        i1 = min(len(jump), int(math.ceil((bt + 0.15) * fps)))
        if i1 <= i0:
            continue
        j_pk = i0 + int(np.argmax(jump[i0:i1]))
        errors_ms.append((j_pk / fps - bt) * 1000.0)
        if (j_pk + 1) / fps <= bt + 1e-6:
            premature += 1
    return float(np.mean(errors_ms)), premature


class TestVisualizerSync(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.mkdtemp(prefix="vis_sync_test_")
        self.ffmpeg = music_visualizer.resolve_ffmpeg()
        pcm, beats = _generate_beat_track(duration_sec=8.0, bpm=128.0, sample_rate=48000)
        self.beats = beats
        self.wav_path = os.path.join(self.tmp_dir, "beat_128bpm.wav")
        _write_wav(self.wav_path, pcm, sample_rate=48000)

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def test_beat_attack_latency_is_near_zero_at_24fps(self) -> None:
        fps = 24.0
        feats = music_visualizer.analyze_audio(
            self.wav_path,
            fps=fps,
            n_bars=64,
            ffmpeg_path=self.ffmpeg,
        )
        base = np.full((64, 64, 3), 80, dtype=np.uint8)

        cpu_renderer = music_visualizer.VisualizerRenderer(
            base, size=64, seed=42, device="cpu", fps=fps
        )
        cpu_smooth_kicks = np.zeros(feats.n_frames, dtype=np.float32)
        for i in range(feats.n_frames):
            cpu_renderer._apply_background_fx(
                i,
                i / fps,
                float(feats.bass[i]),
                float(feats.rms[i]),
                float(feats.kick[i]),
                section=float(feats.section[i]),
            )
            cpu_smooth_kicks[i] = float(cpu_renderer.smooth_kick)

        spec_err = _mean_peak_error_ms(feats.spectrum.mean(axis=1), fps, self.beats)
        bass_err = _mean_peak_error_ms(feats.bass, fps, self.beats)
        kick_err = _mean_peak_error_ms(feats.kick, fps, self.beats)
        bg_cpu_err = _mean_peak_error_ms(cpu_smooth_kicks, fps, self.beats)

        self.assertLess(abs(spec_err), 30.0, msg=f"spectrum latency={spec_err:.1f}ms")
        self.assertLess(abs(bass_err), 28.0, msg=f"bass latency={bass_err:.1f}ms")
        self.assertLess(abs(kick_err), 22.0, msg=f"kick latency={kick_err:.1f}ms")
        self.assertLess(abs(bg_cpu_err), 22.0, msg=f"cpu smooth_kick latency={bg_cpu_err:.1f}ms")

        kick_hit_err, kick_premature = _mean_hit_jump_error_ms(feats.kick, fps, self.beats)
        cpu_hit_err, cpu_premature = _mean_hit_jump_error_ms(cpu_smooth_kicks, fps, self.beats)
        self.assertLess(abs(kick_hit_err), 15.0, msg=f"kick hit latency={kick_hit_err:.1f}ms")
        self.assertEqual(kick_premature, 0, msg=f"kick premature hits={kick_premature}")
        self.assertLess(abs(cpu_hit_err), 15.0, msg=f"cpu hit latency={cpu_hit_err:.1f}ms")
        self.assertEqual(cpu_premature, 0, msg=f"cpu premature hits={cpu_premature}")

        try:
            import torch_directml  # type: ignore

            has_dml = torch_directml.device_count() > 0
        except Exception:
            has_dml = False

        if has_dml:
            dml_fader = music_visualizer.DmlBackgroundFader(
                base, size=64, intensity=1.0, fps=fps
            )
            dml_smooth_kicks = np.zeros(feats.n_frames, dtype=np.float32)
            for i in range(feats.n_frames):
                dml_fader.apply(
                    i,
                    i / fps,
                    float(feats.bass[i]),
                    float(feats.rms[i]),
                    float(feats.kick[i]),
                    section=float(feats.section[i]),
                )
                dml_smooth_kicks[i] = float(dml_fader.smooth_kick)
            bg_dml_err = _mean_peak_error_ms(dml_smooth_kicks, fps, self.beats)
            dml_hit_err, dml_premature = _mean_hit_jump_error_ms(dml_smooth_kicks, fps, self.beats)
            self.assertLess(abs(bg_dml_err), 22.0, msg=f"dml smooth_kick latency={bg_dml_err:.1f}ms")
            self.assertLess(abs(dml_hit_err), 15.0, msg=f"dml hit latency={dml_hit_err:.1f}ms")
            self.assertEqual(dml_premature, 0, msg=f"dml premature hits={dml_premature}")

    def test_no_premature_kick_before_beat_at_24fps(self) -> None:
        sr = 48000
        dur = 3.0
        n = int(sr * dur)
        pcm = np.zeros(n, dtype=np.float32)
        for bt in (0.5, 1.0, 1.5, 2.0, 2.5):
            i0 = int(round(bt * sr))
            blen = int(0.15 * sr)
            tt = np.arange(blen, dtype=np.float32) / float(sr)
            freq_env = 50.0 + 80.0 * np.exp(-tt / 0.025)
            phase = 2.0 * np.pi * np.cumsum(freq_env) / float(sr)
            pcm[i0 : i0 + blen] += np.sin(phase) * np.exp(-tt / 0.065) * 0.9

        crisp_wav = os.path.join(self.tmp_dir, "crisp_1s.wav")
        _write_wav(crisp_wav, pcm, sample_rate=sr)
        feats = music_visualizer.analyze_audio(
            crisp_wav, fps=24.0, n_bars=64, ffmpeg_path=self.ffmpeg
        )
        self.assertLess(float(feats.kick[23]), 0.15, msg=f"premature kick[23]={feats.kick[23]:.3f}")
        self.assertGreater(float(feats.kick[24]), 0.70, msg=f"missed beat kick[24]={feats.kick[24]:.3f}")

    def test_scale_alpha_preserves_time_constant(self) -> None:
        self.assertAlmostEqual(
            music_visualizer._scale_alpha(0.30, 24.0),
            0.30,
            places=6,
        )
        a48 = music_visualizer._scale_alpha(0.30, 48.0)
        self.assertAlmostEqual((1.0 - a48) ** 2, 1.0 - 0.30, places=6)
        self.assertEqual(music_visualizer._scale_alpha(0.0, 30.0), 0.0)
        self.assertEqual(music_visualizer._scale_alpha(1.0, 30.0), 1.0)

    def test_cross_fps_consistency_24_vs_30(self) -> None:
        f24 = music_visualizer.analyze_audio(
            self.wav_path, fps=24.0, n_bars=64, ffmpeg_path=self.ffmpeg
        )
        f30 = music_visualizer.analyze_audio(
            self.wav_path, fps=30.0, n_bars=64, ffmpeg_path=self.ffmpeg
        )
        t_grid = np.linspace(0.5, 7.5, 701)
        t24 = (np.arange(f24.n_frames) + 0.5) / 24.0
        t30 = (np.arange(f30.n_frames) + 0.5) / 30.0

        kick_corr = float(
            np.corrcoef(
                np.interp(t_grid, t24, f24.kick),
                np.interp(t_grid, t30, f30.kick),
            )[0, 1]
        )
        spec_corr = float(
            np.corrcoef(
                np.interp(t_grid, t24, f24.spectrum.mean(axis=1)),
                np.interp(t_grid, t30, f30.spectrum.mean(axis=1)),
            )[0, 1]
        )
        self.assertGreaterEqual(kick_corr, 0.94, msg=f"kick_corr={kick_corr:.4f}")
        self.assertGreaterEqual(spec_corr, 0.96, msg=f"spec_corr={spec_corr:.4f}")

    def test_single_frame_and_silent_audio_safe(self) -> None:
        for dur_sec in (0.05, 0.20, 0.50, 1.00):
            path = os.path.join(self.tmp_dir, f"silent_{dur_sec:.2f}.wav")
            _write_wav(path, np.zeros(int(48000 * dur_sec), dtype=np.float32), 48000)
            feats = music_visualizer.analyze_audio(
                path, fps=24.0, n_bars=64, ffmpeg_path=self.ffmpeg
            )
            self.assertGreaterEqual(feats.n_frames, 1)
            self.assertEqual(feats.spectrum.shape, (feats.n_frames, 64))
            for arr in (
                feats.bass,
                feats.mid,
                feats.high,
                feats.rms,
                feats.kick,
                feats.section,
            ):
                self.assertEqual(arr.shape, (feats.n_frames,))
                self.assertTrue(np.all(np.isfinite(arr)))


if __name__ == "__main__":
    unittest.main(verbosity=2)
