"""
music_visualizer.py の CLI・E2E 生成・キャンセル・異常系テスト。
"""

import json
import math
import os
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import wave
from unittest import mock

from PIL import Image

# python/ を import パスに追加
PYTHON_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PYTHON_DIR)

import music_visualizer  # noqa: E402


SCRIPT_PATH = os.path.join(PYTHON_DIR, "music_visualizer.py")


def _write_wav(path: str, duration_sec: float, freq: float = 440.0, silent: bool = False) -> None:
    sample_rate = 16000
    n_samples = int(round(sample_rate * duration_sec))
    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(n_samples):
            val = 0 if silent else int(12000 * math.sin(2.0 * math.pi * freq * i / sample_rate))
            frames.extend(struct.pack("<h", val))
        wf.writeframes(bytes(frames))


def _write_png(path: str, width: int = 320, height: int = 180) -> None:
    img = Image.new("RGB", (width, height), (30, 90, 180))
    for x in range(width // 2, width):
        for y in range(height):
            img.putpixel((x, y), (220, 80, 90))
    img.save(path)


class TestVisualizerCli(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir_obj = tempfile.TemporaryDirectory()
        self.tmpdir = self._tmpdir_obj.name

    def tearDown(self) -> None:
        self._tmpdir_obj.cleanup()

    def test_e2e_552_1sec_mp4_and_ndjson_streams(self) -> None:
        img_path = os.path.join(self.tmpdir, "cover.png")
        wav_path = os.path.join(self.tmpdir, "tone.wav")
        out_path = os.path.join(self.tmpdir, "out.mp4")
        _write_png(img_path)
        _write_wav(wav_path, duration_sec=1.2)

        cmd = [
            sys.executable,
            SCRIPT_PATH,
            "-i", img_path,
            "-a", wav_path,
            "-o", out_path,
            "--size", "552",
            "--fps", "24",
            "--duration", "1",
            "--seed", "42",
            "--device", "cpu",
            "--json-progress",
            "--quiet",
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(proc.returncode, 0, msg=proc.stderr)
        self.assertTrue(os.path.isfile(out_path))
        self.assertGreater(os.path.getsize(out_path), 0)

        events = [json.loads(line) for line in proc.stdout.strip().splitlines() if line.strip()]
        phases = [ev.get("phase") for ev in events if ev.get("type") in ("phase", "progress")]
        self.assertIn("prepare", phases)
        self.assertIn("analyze", phases)
        self.assertIn("render", phases)
        self.assertIn("encode", phases)
        self.assertEqual(events[-1]["type"], "done")
        self.assertEqual(events[-1]["seed"], 42)

        # ffmpeg でストリーム情報（h264 / aac / 552x552 / 尺約1秒）を検証
        ffmpeg = music_visualizer.resolve_ffmpeg()
        probe = subprocess.run(
            [ffmpeg, "-i", out_path],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        info = probe.stderr
        self.assertIn("h264", info.lower())
        self.assertIn("aac", info.lower())
        self.assertIn("552x552", info)
        self.assertIn("00:00:01.", info)

    def test_silent_wav_succeeds_without_nan(self) -> None:
        img_path = os.path.join(self.tmpdir, "cover.png")
        wav_path = os.path.join(self.tmpdir, "silent.wav")
        out_path = os.path.join(self.tmpdir, "silent.mp4")
        _write_png(img_path, 200, 200)
        _write_wav(wav_path, duration_sec=0.8, silent=True)

        cmd = [
            sys.executable,
            SCRIPT_PATH,
            "-i", img_path,
            "-a", wav_path,
            "-o", out_path,
            "--size", "552",
            "--duration", "0.5",
            "--device", "cpu",
            "--json-progress",
            "--quiet",
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(proc.returncode, 0, msg=proc.stderr)
        self.assertTrue(os.path.isfile(out_path))

    def test_unicode_and_spaces_in_paths(self) -> None:
        unicode_dir = os.path.join(self.tmpdir, "テスト 曲 🎵")
        os.makedirs(unicode_dir, exist_ok=True)
        img_path = os.path.join(unicode_dir, "カバー 画像.png")
        wav_path = os.path.join(unicode_dir, "音源 ファイル.wav")
        out_path = os.path.join(unicode_dir, "出力 動画.mp4")
        _write_png(img_path, 160, 160)
        _write_wav(wav_path, duration_sec=0.8)

        cmd = [
            sys.executable,
            SCRIPT_PATH,
            "-i", img_path,
            "-a", wav_path,
            "-o", out_path,
            "--size", "552",
            "--duration", "0.5",
            "--device", "cpu",
            "--json-progress",
            "--quiet",
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(proc.returncode, 0, msg=proc.stderr)
        self.assertTrue(os.path.isfile(out_path))

    def test_cancel_file_aborts_and_removes_partial_output(self) -> None:
        img_path = os.path.join(self.tmpdir, "cover.png")
        wav_path = os.path.join(self.tmpdir, "tone.wav")
        out_path = os.path.join(self.tmpdir, "canceled.mp4")
        cancel_path = os.path.join(self.tmpdir, "cancel")
        _write_png(img_path)
        _write_wav(wav_path, duration_sec=8.0)

        cmd = [
            sys.executable,
            SCRIPT_PATH,
            "-i", img_path,
            "-a", wav_path,
            "-o", out_path,
            "--size", "552",
            "--duration", "8",
            "--device", "cpu",
            "--json-progress",
            "--quiet",
            "--cancel-file", cancel_path,
        ]
        env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            env=env,
        )
        lines: list[str] = []
        assert proc.stdout is not None
        deadline = time.monotonic() + 30.0
        canceled_written = False
        while time.monotonic() < deadline:
            line = proc.stdout.readline()
            if not line:
                if proc.poll() is not None:
                    break
                continue
            lines.append(line.strip())
            if not canceled_written and '"phase": "render"' in line:
                with open(cancel_path, "w", encoding="utf-8") as f:
                    f.write("cancel")
                canceled_written = True
                break

        rest_out, stderr = proc.communicate(timeout=30)
        lines.extend(l.strip() for l in rest_out.splitlines() if l.strip())

        self.assertTrue(canceled_written, msg="render フェーズ到達前に終了しました")
        self.assertNotEqual(proc.returncode, 0)
        self.assertFalse(os.path.exists(out_path))
        events = [json.loads(l) for l in lines if l.startswith("{")]
        error_events = [ev for ev in events if ev.get("type") == "error"]
        self.assertTrue(error_events, msg=f"error イベントがありません: {lines} / {stderr}")
        self.assertEqual(error_events[-1].get("code"), "E_CANCELED")

    def test_ensure_cv2_raises_when_missing(self) -> None:
        with mock.patch.object(music_visualizer, "cv2", None):
            with self.assertRaises(music_visualizer.VisualizerError) as ctx:
                music_visualizer.ensure_cv2()
            self.assertEqual(ctx.exception.code, "E_CV2_NOT_FOUND")

    def test_dash_prefixed_metadata_via_equals_syntax(self) -> None:
        img_path = os.path.join(self.tmpdir, "cover.png")
        wav_path = os.path.join(self.tmpdir, "tone.wav")
        out_path = os.path.join(self.tmpdir, "dash_meta.mp4")
        _write_png(img_path, 160, 160)
        _write_wav(wav_path, duration_sec=0.8)

        cmd = [
            sys.executable,
            SCRIPT_PATH,
            "-i", img_path,
            "-a", wav_path,
            "-o", out_path,
            "--size", "552",
            "--duration", "0.5",
            "--device", "cpu",
            "--meta-title=-Dash Title",
            "--meta-artist=--Dash Artist",
            "--json-progress",
            "--quiet",
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(proc.returncode, 0, msg=proc.stderr)
        self.assertTrue(os.path.isfile(out_path))
        self.assertGreater(os.path.getsize(out_path), 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
