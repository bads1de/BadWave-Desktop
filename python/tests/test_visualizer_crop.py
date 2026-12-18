"""
music_visualizer.py のクロップ・画像読み込み・進捗出力の単体テスト。

unittest でも直接実行でも動作する:
  python -m unittest python/tests/test_visualizer_crop.py -v
  python python/tests/test_visualizer_crop.py
"""

import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

import numpy as np
from PIL import Image

# python/ を import パスに追加
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from music_visualizer import (  # noqa: E402
    ProgressReporter,
    VisualizerError,
    load_square_image,
    parse_hex_color,
    resolve_ffmpeg,
)


def _make_landscape(path: str) -> None:
    """左が赤、右が青の 1600x900 画像を作る。"""
    img = Image.new("RGB", (1600, 900), (255, 0, 0))
    for x in range(800, 1600):
        for y in range(0, 900):
            img.putpixel((x, y), (0, 0, 255))
    img.save(path)


class TestVisualizerCrop(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir_obj = tempfile.TemporaryDirectory()
        self.tmpdir = self._tmpdir_obj.name

    def tearDown(self) -> None:
        self._tmpdir_obj.cleanup()

    def test_crop_left_center_right(self) -> None:
        path = os.path.join(self.tmpdir, "landscape.png")
        _make_landscape(path)

        left = load_square_image(path, 64, crop_x=0.0, crop_y=0.5)
        center = load_square_image(path, 64, crop_x=0.5, crop_y=0.5)
        right = load_square_image(path, 64, crop_x=1.0, crop_y=0.5)

        self.assertEqual(left.shape, (64, 64, 3))
        self.assertEqual(center.shape, (64, 64, 3))
        self.assertEqual(right.shape, (64, 64, 3))

        # 左端は赤、右端は青
        self.assertGreater(left[:, :, 0].mean(), 200)
        self.assertLess(left[:, :, 2].mean(), 50)
        self.assertGreater(right[:, :, 2].mean(), 200)
        self.assertLess(right[:, :, 0].mean(), 50)

        # 中央は赤と青の両方が入る
        self.assertGreater(center[:, :, 0].mean(), 50)
        self.assertGreater(center[:, :, 2].mean(), 50)

    def test_crop_scale(self) -> None:
        path = os.path.join(self.tmpdir, "landscape.png")
        _make_landscape(path)
        out = load_square_image(path, 64, crop_x=0.5, crop_y=0.5, crop_scale=0.5)
        self.assertEqual(out.shape, (64, 64, 3))
        # 中央の 450px 正方形は、赤と青の境界を含む
        self.assertGreater(out[:, :, 0].mean(), 50)
        self.assertGreater(out[:, :, 2].mean(), 50)

    def test_crop_scale_boundaries(self) -> None:
        path = os.path.join(self.tmpdir, "landscape.png")
        _make_landscape(path)
        for scale in (0.01, 0.05, 0.5, 1.0, 2.0):
            out = load_square_image(
                path, 64, crop_x=0.5, crop_y=0.5, crop_scale=scale
            )
            self.assertEqual(out.shape, (64, 64, 3))

    def test_clamp(self) -> None:
        path = os.path.join(self.tmpdir, "landscape.png")
        _make_landscape(path)
        # 範囲外の値でも例外にならず、端にクランプされる
        out = load_square_image(path, 32, crop_x=-10.0, crop_y=99.0)
        self.assertEqual(out.shape, (32, 32, 3))
        self.assertGreater(out[:, :, 0].mean(), 200)  # 左端

    def test_square_image(self) -> None:
        path = os.path.join(self.tmpdir, "square.png")
        Image.new("RGB", (300, 300), (40, 120, 200)).save(path)
        out = load_square_image(path, 64, crop_x=0.0, crop_y=0.0)
        self.assertEqual(out.shape, (64, 64, 3))
        self.assertLess(abs(int(out[:, :, 0].mean()) - 40), 3)
        self.assertLess(abs(int(out[:, :, 1].mean()) - 120), 3)
        self.assertLess(abs(int(out[:, :, 2].mean()) - 200), 3)

    def test_exif_orientation_90_transposed(self) -> None:
        # 元の横長画像: 左半分が赤、右半分が青 (200x100)
        # EXIF Orientation = 6 (時計回りに90度回転して表示) を付与すると、
        # 表示上は 100x200 の縦長になり、上半分が赤・下半分が青になる
        path = os.path.join(self.tmpdir, "exif_rot90.jpg")
        img = Image.new("RGB", (200, 100), (255, 0, 0))
        for x in range(100, 200):
            for y in range(0, 100):
                img.putpixel((x, y), (0, 0, 255))
        exif = Image.Exif()
        exif[274] = 6  # Orientation: Rotate 90 CW
        img.save(path, exif=exif, quality=95)

        top = load_square_image(path, 64, crop_x=0.5, crop_y=0.0)
        bottom = load_square_image(path, 64, crop_x=0.5, crop_y=1.0)

        # 上側クロップは赤、下側クロップは青になること
        self.assertGreater(top[:, :, 0].mean(), 200)
        self.assertLess(top[:, :, 2].mean(), 50)
        self.assertGreater(bottom[:, :, 2].mean(), 200)
        self.assertLess(bottom[:, :, 0].mean(), 50)

    def test_alpha_composite(self) -> None:
        path = os.path.join(self.tmpdir, "alpha.png")
        # 完全透明の RGBA。黒背景ではなくアプリ背景色に合成される
        Image.new("RGBA", (128, 128), (0, 0, 0, 0)).save(path)
        out = load_square_image(path, 32)
        self.assertEqual(out.shape, (32, 32, 3))
        self.assertGreater(out[:, :, 0].mean(), 5)  # 完全な黒ではない
        self.assertGreater(out[:, :, 1].mean(), 5)
        self.assertGreater(out[:, :, 2].mean(), 5)

    def test_invalid_image(self) -> None:
        path = os.path.join(self.tmpdir, "broken.jpg")
        with open(path, "wb") as f:
            f.write(b"not an image")
        with self.assertRaises(VisualizerError) as ctx:
            load_square_image(path, 32)
        self.assertEqual(ctx.exception.code, "E_IMAGE_LOAD")

    def test_parse_hex_color(self) -> None:
        self.assertEqual(parse_hex_color("#F7F5F1"), (247, 245, 241))
        self.assertIsNone(parse_hex_color(None))

    def test_resolve_ffmpeg(self) -> None:
        path = resolve_ffmpeg()
        self.assertTrue(os.path.isfile(path))


class TestProgressReporter(unittest.TestCase):
    def test_progress_throttling_and_force(self) -> None:
        buf = io.StringIO()
        reporter = ProgressReporter(json_mode=True, quiet=True)
        with redirect_stdout(buf):
            # 1回目 (1.0%) は出力される
            reporter.progress("render", 1, 100)
            # 同一整数% (1.4%) かつ直後なので間引かれる
            reporter.progress("render", 14, 1000)
            # 異なる整数% (2.0%) でも、ここでもし整数%変化で通るなら出力されるか確認
            # (間引き仕様: 整数%が同一かつ250ms未満ならスキップ、整数%が変われば出力、またはforce=Trueで必ず出力)
            reporter.progress("render", 2, 100)
            # 同じ整数%だが force=True は必ず出力される
            reporter.progress("render", 2, 100, force=True)

        lines = [json.loads(line) for line in buf.getvalue().strip().splitlines()]
        self.assertEqual(len(lines), 3)
        self.assertEqual(lines[0]["percent"], 1.0)
        self.assertEqual(lines[1]["percent"], 2.0)
        self.assertEqual(lines[2]["percent"], 2.0)

    def test_encode_phase_outputs_valid_json(self) -> None:
        buf = io.StringIO()
        reporter = ProgressReporter(json_mode=True, quiet=True)
        with redirect_stdout(buf):
            reporter.phase("encode", "動画を仕上げ中...")
        payload = json.loads(buf.getvalue().strip())
        self.assertEqual(
            payload,
            {"type": "phase", "phase": "encode", "message": "動画を仕上げ中..."},
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
