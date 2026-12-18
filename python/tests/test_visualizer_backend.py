"""
music_visualizer.py の CPU / DirectML バックエンドとフォールバックのテスト。
"""

import io
import math
import os
import sys
import unittest
from contextlib import redirect_stderr
from unittest import mock

import cv2
import numpy as np

# python/ を import パスに追加
PYTHON_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PYTHON_DIR)

import music_visualizer  # noqa: E402


def _make_test_image(size: int = 552) -> np.ndarray:
    img = np.zeros((size, size, 3), dtype=np.uint8)
    img[:, : size // 2] = (40, 120, 210)
    img[:, size // 2 :] = (230, 90, 60)
    return img


def _make_textured_test_image(size: int = 552) -> np.ndarray:
    """横ズレや走査線崩壊を検知できるよう、曲線・グラデーション・微細テクスチャを含む画像を作る。"""
    y, x = np.mgrid[0:size, 0:size]
    img = np.zeros((size, size, 3), dtype=np.uint8)
    freq_x = max(8.0, size / 13.8)
    freq_y = max(6.0, size / 22.0)
    img[:, :, 0] = np.clip(
        40 + 180 * (np.sin(x / freq_x) ** 2) + 30 * np.cos(y / freq_y),
        0,
        255,
    ).astype(np.uint8)
    img[:, :, 1] = np.clip(
        60 + 140 * (y / float(size)) + 40 * np.sin((x + y) / max(8.0, size / 18.4)),
        0,
        255,
    ).astype(np.uint8)
    img[:, :, 2] = np.clip(
        180 - 120 * (x / float(size)) + 30 * np.cos((x - y) / max(6.0, size / 27.6)),
        0,
        255,
    ).astype(np.uint8)
    cv2.circle(
        img,
        (size // 2, size // 2),
        max(8, size // 5),
        (240, 220, 190),
        -1,
    )
    cv2.rectangle(
        img,
        (size // 5, size // 5),
        (int(size * 0.4), int(size * 0.48)),
        (20, 40, 90),
        -1,
    )
    return img


class TestVisualizerBackend(unittest.TestCase):
    def test_cpu_renderer_returns_552_uint8(self) -> None:
        base = _make_test_image(552)
        renderer = music_visualizer.VisualizerRenderer(base, size=552, seed=42, device="cpu")
        spec = np.full(64, 0.4, dtype=np.float32)
        frame = renderer.render_frame(
            frame_idx=5,
            t=0.25,
            spec=spec,
            bass=0.6,
            mid=0.4,
            high=0.3,
            rms=0.5,
            kick=0.7,
            section=0.8,
        )
        self.assertEqual(frame.shape, (552, 552, 3))
        self.assertEqual(frame.dtype, np.uint8)

    def test_auto_falls_back_to_cpu_when_dml_init_fails(self) -> None:
        base = _make_test_image(256)
        with mock.patch.object(
            music_visualizer, "DmlBackgroundFader", side_effect=RuntimeError("no dml")
        ):
            stderr_buf = io.StringIO()
            with redirect_stderr(stderr_buf):
                renderer = music_visualizer.VisualizerRenderer(
                    base, size=256, seed=42, device="auto"
                )
        self.assertIsNone(renderer._dml_bg)
        frame = renderer.render_frame(
            frame_idx=0,
            t=0.0,
            spec=np.zeros(64, dtype=np.float32),
            bass=0.2,
            mid=0.2,
            high=0.2,
            rms=0.2,
            kick=0.1,
            section=0.0,
        )
        self.assertEqual(frame.shape, (256, 256, 3))

    def test_gpu_mode_raises_when_dml_init_fails(self) -> None:
        base = _make_test_image(256)
        with mock.patch.object(
            music_visualizer, "DmlBackgroundFader", side_effect=RuntimeError("no dml")
        ):
            with self.assertRaises(music_visualizer.VisualizerError) as ctx:
                music_visualizer.VisualizerRenderer(
                    base, size=256, seed=42, device="gpu"
                )
        self.assertEqual(ctx.exception.code, "E_GPU_UNAVAILABLE")

    def test_auto_falls_back_to_cpu_when_dml_runtime_fails(self) -> None:
        base = _make_test_image(256)

        class BrokenDml:
            def __init__(self, *args, **kwargs) -> None:
                self.smooth_kick = 0.8

            def apply(self, *args, **kwargs):
                raise RuntimeError("unsupported op")

        with mock.patch.object(music_visualizer, "DmlBackgroundFader", BrokenDml):
            renderer = music_visualizer.VisualizerRenderer(
                base, size=256, seed=42, device="auto"
            )
            self.assertIsNotNone(renderer._dml_bg)
            stderr_buf = io.StringIO()
            with redirect_stderr(stderr_buf):
                frame = renderer.render_frame(
                    frame_idx=1,
                    t=0.1,
                    spec=np.full(64, 0.3, dtype=np.float32),
                    bass=0.5,
                    mid=0.4,
                    high=0.3,
                    rms=0.4,
                    kick=0.0,
                    section=0.7,
                )

        self.assertIsNone(renderer._dml_bg)
        self.assertGreater(renderer.smooth_kick, 0.3)
        self.assertIn("falling back to CPU", stderr_buf.getvalue())
        self.assertEqual(frame.shape, (256, 256, 3))
        self.assertEqual(frame.dtype, np.uint8)

    def _skip_if_no_dml(self) -> None:
        try:
            import torch_directml  # type: ignore

            if torch_directml.device_count() <= 0:
                self.skipTest("DirectML デバイスがありません")
        except Exception as exc:
            self.skipTest(f"torch_directml を利用できません: {exc}")

    def test_directml_blur_matches_cv2_gaussian_blur(self) -> None:
        self._skip_if_no_dml()
        rng = np.random.default_rng(99)
        for size in (552, 32):
            img = rng.integers(0, 256, size=(size, size, 3), dtype=np.uint8)
            dml = music_visualizer.DmlBackgroundFader(img, size=size, intensity=1.0)
            for sx, sy in ((5.0, 2.0), (1.5, 4.5), (10.15, 5.6)):
                with dml.torch.no_grad():
                    blur_dml = (
                        dml._blur(dml.base, sx, sy)
                        .squeeze(0)
                        .permute(1, 2, 0)
                        .contiguous()
                        .cpu()
                        .numpy()
                    )
                blur_cv = cv2.GaussianBlur(img.astype(np.float32), (0, 0), sigmaX=sx, sigmaY=sy)
                diff = np.abs(blur_dml - blur_cv)
                self.assertLess(
                    float(diff.max()),
                    0.05,
                    msg=f"size={size} sigma=({sx},{sy}) max_diff={float(diff.max()):.4f}",
                )
                self.assertLess(
                    float(diff.mean()),
                    0.01,
                    msg=f"size={size} sigma=({sx},{sy}) mean_diff={float(diff.mean()):.4f}",
                )

    def test_directml_vs_cpu_psnr_when_available(self) -> None:
        self._skip_if_no_dml()

        base = _make_textured_test_image(552)
        spec = np.full(64, 0.45, dtype=np.float32)
        cpu_renderer = music_visualizer.VisualizerRenderer(
            base, size=552, seed=42, device="cpu"
        )
        gpu_renderer = music_visualizer.VisualizerRenderer(
            base, size=552, seed=42, device="gpu"
        )
        self.assertIsNotNone(gpu_renderer._dml_bg)

        cases = [
            (0, 0.0, 0.2, 0.2, 0.1, 0.2, 0.1, 0.0),
            (5, 5 / 24.0, 0.55, 0.45, 0.35, 0.5, 0.5, 0.5),
            (12, 0.5, 0.7, 0.5, 0.3, 0.6, 0.8, 0.9),
        ]
        for frame_idx, t, bass, mid, high, rms, kick, section in cases:
            bg_cpu = cpu_renderer._apply_background_fx(
                frame_idx, t, bass, rms, kick, section=section
            )
            bg_gpu = gpu_renderer._apply_background_fx(
                frame_idx, t, bass, rms, kick, section=section
            )
            self.assertTrue(bg_gpu.flags.c_contiguous)
            self.assertEqual(bg_cpu.shape, bg_gpu.shape)
            self.assertEqual(bg_cpu.dtype, bg_gpu.dtype)

            for axis in (0, 1):
                grad_cpu = float(np.abs(np.diff(bg_cpu.astype(np.float32), axis=axis)).mean())
                grad_gpu = float(np.abs(np.diff(bg_gpu.astype(np.float32), axis=axis)).mean())
                rel_err = abs(grad_gpu - grad_cpu) / max(grad_cpu, 1e-6)
                self.assertLess(
                    rel_err,
                    0.15,
                    msg=f"frame={frame_idx} axis={axis} grad_cpu={grad_cpu:.3f} grad_gpu={grad_gpu:.3f}",
                )

            cpu_frame = cpu_renderer.render_frame(
                frame_idx=frame_idx,
                t=t,
                spec=spec,
                bass=bass,
                mid=mid,
                high=high,
                rms=rms,
                kick=kick,
                section=section,
            )
            gpu_frame = gpu_renderer.render_frame(
                frame_idx=frame_idx,
                t=t,
                spec=spec,
                bass=bass,
                mid=mid,
                high=high,
                rms=rms,
                kick=kick,
                section=section,
            )

            self.assertEqual(cpu_frame.shape, gpu_frame.shape)
            self.assertEqual(cpu_frame.dtype, gpu_frame.dtype)
            mse = float(np.mean((cpu_frame.astype(np.float64) - gpu_frame.astype(np.float64)) ** 2))
            psnr = 100.0 if mse == 0 else 20.0 * math.log10(255.0 / math.sqrt(mse))
            self.assertGreaterEqual(
                psnr,
                35.0,
                msg=f"frame={frame_idx} PSNR が閾値未満です: {psnr:.2f}dB",
            )

    def test_directml_handles_small_size_and_high_intensity(self) -> None:
        self._skip_if_no_dml()

        base = _make_textured_test_image(64)
        spec = np.full(64, 0.5, dtype=np.float32)
        cpu_renderer = music_visualizer.VisualizerRenderer(
            base, size=64, intensity=2.0, seed=42, device="cpu"
        )
        gpu_renderer = music_visualizer.VisualizerRenderer(
            base, size=64, intensity=2.0, seed=42, device="gpu"
        )
        cpu_frame = cpu_renderer.render_frame(
            frame_idx=8, t=8 / 24.0, spec=spec, bass=0.9, mid=0.7, high=0.6, rms=0.85, kick=1.0, section=1.0
        )
        gpu_frame = gpu_renderer.render_frame(
            frame_idx=8, t=8 / 24.0, spec=spec, bass=0.9, mid=0.7, high=0.6, rms=0.85, kick=1.0, section=1.0
        )
        self.assertEqual(gpu_frame.shape, (64, 64, 3))
        self.assertEqual(gpu_frame.dtype, np.uint8)
        mse = float(np.mean((cpu_frame.astype(np.float64) - gpu_frame.astype(np.float64)) ** 2))
        psnr = 100.0 if mse == 0 else 20.0 * math.log10(255.0 / math.sqrt(mse))
        self.assertGreaterEqual(psnr, 25.0, msg=f"small size PSNR が閾値未満です: {psnr:.2f}dB")


if __name__ == "__main__":
    unittest.main(verbosity=2)
