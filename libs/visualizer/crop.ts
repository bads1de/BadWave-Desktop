import type { VisualizerCrop, VisualizerCropValues } from "@/types/local";

export const MIN_CROP_SCALE = 0.05;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 画像が正方形に近いか（許容誤差 1%） */
export function isNearlySquare(width: number, height: number): boolean {
  if (width <= 0 || height <= 0) return false;
  return Math.abs(width - height) / Math.max(width, height) < 0.01;
}

/** 保存値・UI 値を安全な範囲に丸める */
export function normalizeCrop(crop: Partial<VisualizerCrop>): VisualizerCrop {
  return {
    centerX: clamp(Number(crop.centerX ?? 0.5), 0, 1),
    centerY: clamp(Number(crop.centerY ?? 0.5), 0, 1),
    scale: clamp(Number(crop.scale ?? 1), MIN_CROP_SCALE, 1),
  };
}

/**
 * クロップ中心を、画像からはみ出さない範囲にクランプする。
 * 画像が横長で scale=1 のときは centerY は 0.5 固定、など。
 */
export function clampCropToImage(
  crop: VisualizerCrop,
  width: number,
  height: number,
): VisualizerCrop {
  const normalized = normalizeCrop(crop);
  if (width <= 0 || height <= 0) return normalized;

  const side = Math.min(width, height) * normalized.scale;
  const halfX = side / (2 * width);
  const halfY = side / (2 * height);

  return {
    centerX:
      width > side ? clamp(normalized.centerX, halfX, 1 - halfX) : 0.5,
    centerY:
      height > side ? clamp(normalized.centerY, halfY, 1 - halfY) : 0.5,
    scale: normalized.scale,
  };
}

/**
 * UI の center/scale を Python の crop_x / crop_y / crop_scale に変換する。
 */
export function cropStateToValues(
  crop: VisualizerCrop,
  width: number,
  height: number,
): VisualizerCropValues {
  const safe = clampCropToImage(crop, width, height);
  if (width <= 0 || height <= 0) {
    return { cropX: 0.5, cropY: 0.5, cropScale: safe.scale };
  }

  const side = Math.min(width, height) * safe.scale;
  const left = clamp(
    safe.centerX * width - side / 2,
    0,
    Math.max(0, width - side),
  );
  const top = clamp(
    safe.centerY * height - side / 2,
    0,
    Math.max(0, height - side),
  );

  return {
    cropX: width > side ? left / (width - side) : 0.5,
    cropY: height > side ? top / (height - side) : 0.5,
    cropScale: side / Math.min(width, height),
  };
}

/** 初期クロップ（全体表示） */
export function defaultCrop(): VisualizerCrop {
  return { centerX: 0.5, centerY: 0.5, scale: 1 };
}
