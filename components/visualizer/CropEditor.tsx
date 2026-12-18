"use client";

/* eslint-disable @next/next/no-img-element */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Crop, Maximize2, RotateCcw, Crosshair } from "lucide-react";
import { cn } from "@/libs/utils";
import type { VisualizerCrop } from "@/types/local";
import {
  clamp,
  clampCropToImage,
  defaultCrop,
  MIN_CROP_SCALE,
} from "@/libs/visualizer/crop";

interface CropEditorProps {
  imageUrl: string;
  crop: VisualizerCrop;
  onChange: (crop: VisualizerCrop) => void;
  onImageSize?: (width: number, height: number) => void;
  disabled?: boolean;
  className?: string;
}

const DISPLAY_SIZE = 320;

const CropEditor: React.FC<CropEditorProps> = ({
  imageUrl,
  crop,
  onChange,
  onImageSize,
  disabled = false,
  className,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [loadError, setLoadError] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    crop: VisualizerCrop;
  } | null>(null);
  const onImageSizeRef = useRef(onImageSize);

  useEffect(() => {
    onImageSizeRef.current = onImageSize;
  }, [onImageSize]);

  const updateImageSize = useCallback(() => {
    const img = imageRef.current;
    if (!img || !img.naturalWidth || !img.naturalHeight) return;
    const size = { width: img.naturalWidth, height: img.naturalHeight };
    setImageSize((prev) =>
      prev && prev.width === size.width && prev.height === size.height
        ? prev
        : size,
    );
    onImageSizeRef.current?.(size.width, size.height);
  }, []);

  useEffect(() => {
    setImageSize(null);
    setLoadError(false);
    const timer = window.setTimeout(updateImageSize, 0);
    return () => window.clearTimeout(timer);
  }, [imageUrl, updateImageSize]);

  const geometry = useMemo(() => {
    if (!imageSize) return null;
    const fitScale = Math.min(
      DISPLAY_SIZE / imageSize.width,
      DISPLAY_SIZE / imageSize.height,
    );
    const displayWidth = imageSize.width * fitScale;
    const displayHeight = imageSize.height * fitScale;
    const imageX = (DISPLAY_SIZE - displayWidth) / 2;
    const imageY = (DISPLAY_SIZE - displayHeight) / 2;

    const side = Math.min(imageSize.width, imageSize.height) * crop.scale;
    const left = clamp(
      crop.centerX * imageSize.width - side / 2,
      0,
      Math.max(0, imageSize.width - side),
    );
    const top = clamp(
      crop.centerY * imageSize.height - side / 2,
      0,
      Math.max(0, imageSize.height - side),
    );
    const cropDisplaySide = side * fitScale;
    const cropX = imageX + left * fitScale;
    const cropY = imageY + top * fitScale;

    return {
      fitScale,
      displayWidth,
      displayHeight,
      imageX,
      imageY,
      side,
      left,
      top,
      cropDisplaySide,
      cropX,
      cropY,
    };
  }, [crop, imageSize]);

  const applyCrop = useCallback(
    (next: VisualizerCrop) => {
      if (!imageSize) return;
      onChange(clampCropToImage(next, imageSize.width, imageSize.height));
    },
    [imageSize, onChange],
  );

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (disabled || !imageSize) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      dragRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        crop,
      };
      setDragging(true);
    },
    [crop, disabled, imageSize],
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || !geometry || !imageSize) return;
      event.preventDefault();
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      applyCrop({
        centerX: drag.crop.centerX + dx / geometry.fitScale / imageSize.width,
        centerY: drag.crop.centerY + dy / geometry.fitScale / imageSize.height,
        scale: drag.crop.scale,
      });
    },
    [applyCrop, geometry, imageSize],
  );

  const handlePointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      dragRef.current = null;
      setDragging(false);
    },
    [],
  );

  const handleWheel = useCallback(
    (event: WheelEvent) => {
      if (disabled || !geometry || !imageSize) return;
      event.preventDefault();
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();

      // 表示座標 → 画像座標
      const px = clamp(event.clientX - rect.left, 0, rect.width);
      const py = clamp(event.clientY - rect.top, 0, rect.height);
      const cursorX = (px - geometry.imageX) / geometry.fitScale;
      const cursorY = (py - geometry.imageY) / geometry.fitScale;

      // カーソルがクロップ枠内のどの相対位置にあるか
      const u = clamp((px - geometry.cropX) / geometry.cropDisplaySide, 0, 1);
      const v = clamp((py - geometry.cropY) / geometry.cropDisplaySide, 0, 1);

      // ホイール上 (deltaY < 0) で拡大 (crop.scale を小さく)、下 (deltaY > 0) で縮小
      const factor = Math.exp(event.deltaY * 0.0015);
      const newScale = clamp(crop.scale * factor, MIN_CROP_SCALE, 1);
      const newSide = Math.min(imageSize.width, imageSize.height) * newScale;
      const newLeft = clamp(
        cursorX - u * newSide,
        0,
        Math.max(0, imageSize.width - newSide),
      );
      const newTop = clamp(
        cursorY - v * newSide,
        0,
        Math.max(0, imageSize.height - newSide),
      );

      applyCrop({
        centerX: (newLeft + newSide / 2) / imageSize.width,
        centerY: (newTop + newSide / 2) / imageSize.height,
        scale: newScale,
      });
    },
    [applyCrop, crop.scale, disabled, geometry, imageSize],
  );

  const handleWheelRef = useRef(handleWheel);
  useEffect(() => {
    handleWheelRef.current = handleWheel;
  }, [handleWheel]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    // React の onWheel は passive 扱いになるため、モーダルスクロール抑止のため passive: false で登録する
    const listener = (event: WheelEvent) => {
      handleWheelRef.current(event);
    };
    el.addEventListener("wheel", listener, { passive: false });
    return () => el.removeEventListener("wheel", listener);
  }, []);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (disabled || !imageSize) return;
      const step = event.shiftKey ? 0.05 : 0.01;
      let next: VisualizerCrop | null = null;
      switch (event.key) {
        case "ArrowLeft":
          next = { ...crop, centerX: crop.centerX - step };
          break;
        case "ArrowRight":
          next = { ...crop, centerX: crop.centerX + step };
          break;
        case "ArrowUp":
          next = { ...crop, centerY: crop.centerY - step };
          break;
        case "ArrowDown":
          next = { ...crop, centerY: crop.centerY + step };
          break;
        case "+":
        case "=":
          next = { ...crop, scale: crop.scale - 0.02 };
          break;
        case "-":
        case "_":
          next = { ...crop, scale: crop.scale + 0.02 };
          break;
        default:
          return;
      }
      event.preventDefault();
      applyCrop(next);
    },
    [applyCrop, crop, disabled, imageSize],
  );

  const resetTo = useCallback(
    (mode: "center" | "fit" | "reset") => {
      if (!imageSize) return;
      if (mode === "fit" || mode === "reset") {
        onChange(defaultCrop());
        return;
      }
      onChange(
        clampCropToImage(
          { ...crop, centerX: 0.5, centerY: 0.5 },
          imageSize.width,
          imageSize.height,
        ),
      );
    },
    [crop, imageSize, onChange],
  );

  return (
    <div className={cn("space-y-3 font-mono", className)}>
      <div className="flex items-center justify-between text-[9px] uppercase tracking-widest text-theme-500/60">
        <span className="flex items-center gap-2">
          <Crop size={12} />
          {"// CROP_PREVIEW 552x552"}
        </span>
        <span className="tabular-nums">
          ZOOM {Math.round((1 / crop.scale) * 100)}%
        </span>
      </div>

      <div
        ref={containerRef}
        role="application"
        aria-label="ビジュアライザーのクロップ位置"
        className={cn(
          "relative mx-auto select-none overflow-hidden border border-theme-500/30 bg-[#0a0a0f]",
          disabled && "opacity-40",
        )}
        style={{ width: DISPLAY_SIZE, height: DISPLAY_SIZE, touchAction: "none" }}
      >
        {geometry ? (
          <>
            <img
              ref={imageRef}
              src={imageUrl}
              alt="クロップ対象のカバー画像"
              draggable={false}
              onLoad={updateImageSize}
              onError={() => setLoadError(true)}
              className="pointer-events-none absolute max-w-none"
              style={{
                left: geometry.imageX,
                top: geometry.imageY,
                width: geometry.displayWidth,
                height: geometry.displayHeight,
              }}
            />

            {/* クロップ枠の外側を暗くする */}
            <div
              className="pointer-events-none absolute"
              style={{
                left: geometry.cropX,
                top: geometry.cropY,
                width: geometry.cropDisplaySide,
                height: geometry.cropDisplaySide,
                boxShadow: "0 0 0 9999px rgba(0, 0, 0, 0.58)",
              }}
            />

            {/* ドラッグ可能なクロップ枠 */}
            <div
              role="slider"
              aria-label="クロップ位置"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(crop.centerX * 100)}
              tabIndex={disabled ? -1 : 0}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onKeyDown={handleKeyDown}
              className={cn(
                "absolute z-10 border-2 border-theme-500/80 shadow-[0_0_20px_rgba(var(--theme-500),0.25)] focus:outline-none focus:ring-1 focus:ring-white/70",
                disabled ? "cursor-not-allowed" : "cursor-grab",
                dragging && "cursor-grabbing",
              )}
              style={{
                left: geometry.cropX,
                top: geometry.cropY,
                width: geometry.cropDisplaySide,
                height: geometry.cropDisplaySide,
              }}
            >
              {/* HUD セーフエリア（出力の左上・右下コーナー） */}
              <div className="pointer-events-none absolute inset-0">
                <div className="absolute left-[4%] top-[4%] h-[16%] w-[26%] border-l border-t border-white/50">
                  <span className="absolute left-1 top-1 text-[7px] uppercase tracking-widest text-white/50">
                    HUD
                  </span>
                </div>
                <div className="absolute bottom-[4%] right-[4%] h-[16%] w-[26%] border-b border-r border-white/50" />
                <div className="absolute inset-x-0 top-1/2 h-px bg-white/10" />
                <div className="absolute inset-y-0 left-1/2 w-px bg-white/10" />
              </div>
            </div>
          </>
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-[10px] uppercase tracking-widest text-theme-500/50">
            {loadError ? "画像を読み込めません" : "画像を読み込み中..."}
          </div>
        )}

        {/* 画像サイズ取得用の隠し probe（geometry が未確定でも onLoad を発火させる） */}
        {!geometry && (
          <img
            ref={imageRef}
            src={imageUrl}
            alt=""
            aria-hidden
            draggable={false}
            onLoad={updateImageSize}
            onError={() => setLoadError(true)}
            className="pointer-events-none absolute h-px w-px opacity-0"
          />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => resetTo("center")}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 border border-theme-500/30 px-2.5 py-1.5 text-[9px] uppercase tracking-widest text-theme-500/70 transition-colors hover:border-theme-500/70 hover:text-white disabled:opacity-40"
        >
          <Crosshair size={11} />
          中央
        </button>
        <button
          type="button"
          onClick={() => resetTo("fit")}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 border border-theme-500/30 px-2.5 py-1.5 text-[9px] uppercase tracking-widest text-theme-500/70 transition-colors hover:border-theme-500/70 hover:text-white disabled:opacity-40"
        >
          <Maximize2 size={11} />
          全体
        </button>
        <button
          type="button"
          onClick={() => resetTo("reset")}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 border border-theme-500/30 px-2.5 py-1.5 text-[9px] uppercase tracking-widest text-theme-500/70 transition-colors hover:border-theme-500/70 hover:text-white disabled:opacity-40"
        >
          <RotateCcw size={11} />
          リセット
        </button>
        <span className="ml-auto text-[8px] uppercase tracking-widest text-theme-500/30">
          枠をドラッグ / ホイールでズーム
        </span>
      </div>
    </div>
  );
};

export default CropEditor;
