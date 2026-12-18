import {
  clampCropToImage,
  cropStateToValues,
  defaultCrop,
  isNearlySquare,
  MIN_CROP_SCALE,
  normalizeCrop,
} from "@/libs/visualizer/crop";

describe("libs/visualizer/crop", () => {
  describe("isNearlySquare", () => {
    it("1% 未満のアスペクト差のみ正方形と判定する", () => {
      expect(isNearlySquare(1000, 1000)).toBe(true);
      expect(isNearlySquare(1000, 995)).toBe(true);
      expect(isNearlySquare(1000, 980)).toBe(false);
      expect(isNearlySquare(1600, 900)).toBe(false);
      expect(isNearlySquare(0, 100)).toBe(false);
      expect(isNearlySquare(-100, 100)).toBe(false);
    });
  });

  describe("normalizeCrop / clampCropToImage", () => {
    it("範囲外入力を安全にクランプする", () => {
      expect(
        normalizeCrop({ centerX: -1, centerY: 2, scale: 0.01 }),
      ).toEqual({
        centerX: 0,
        centerY: 1,
        scale: MIN_CROP_SCALE,
      });

      expect(normalizeCrop({ scale: 2 })).toEqual({
        centerX: 0.5,
        centerY: 0.5,
        scale: 1,
      });
    });

    it("横長画像 (1600x900) の scale=1 では centerY が 0.5 固定、centerX が範囲内にクランプされる", () => {
      expect(
        clampCropToImage({ centerX: 0, centerY: 0, scale: 1 }, 1600, 900),
      ).toEqual({
        centerX: 450 / 1600,
        centerY: 0.5,
        scale: 1,
      });

      expect(
        clampCropToImage({ centerX: 1, centerY: 1, scale: 1 }, 1600, 900),
      ).toEqual({
        centerX: 1 - 450 / 1600,
        centerY: 0.5,
        scale: 1,
      });
    });

    it("縦長画像 (900x1600) の上端・中央・下端クランプが正しく動く", () => {
      expect(
        clampCropToImage({ centerX: 0.2, centerY: 0, scale: 1 }, 900, 1600),
      ).toEqual({
        centerX: 0.5,
        centerY: 450 / 1600,
        scale: 1,
      });

      expect(
        clampCropToImage({ centerX: 0.8, centerY: 1, scale: 1 }, 900, 1600),
      ).toEqual({
        centerX: 0.5,
        centerY: 1 - 450 / 1600,
        scale: 1,
      });
    });
  });

  describe("cropStateToValues", () => {
    it("要件 §15.2 の 1600x900 / 900x900 例と一致する", () => {
      expect(
        cropStateToValues({ centerX: 0.5, centerY: 0.5, scale: 1 }, 1600, 900),
      ).toEqual({
        cropX: 0.5,
        cropY: 0.5,
        cropScale: 1,
      });

      expect(
        cropStateToValues({ centerX: 0.2, centerY: 0.5, scale: 1 }, 1600, 900),
      ).toEqual({
        cropX: 0,
        cropY: 0.5,
        cropScale: 1,
      });

      expect(
        cropStateToValues({ centerX: 0.8, centerY: 0.5, scale: 1 }, 1600, 900),
      ).toEqual({
        cropX: 1,
        cropY: 0.5,
        cropScale: 1,
      });

      const scaled = cropStateToValues(
        { centerX: 0.5, centerY: 0.5, scale: 0.5 },
        1600,
        900,
      );
      expect(scaled.cropX).toBeCloseTo(0.5, 5);
      expect(scaled.cropY).toBeCloseTo(0.5, 5);
      expect(scaled.cropScale).toBeCloseTo(0.5, 5);

      expect(
        cropStateToValues({ centerX: 0.1, centerY: 0.9, scale: 1 }, 900, 900),
      ).toEqual({
        cropX: 0.5,
        cropY: 0.5,
        cropScale: 1,
      });
    });

    it("defaultCrop は中央・全体表示を返す", () => {
      expect(defaultCrop()).toEqual({ centerX: 0.5, centerY: 0.5, scale: 1 });
    });
  });
});
