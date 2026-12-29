"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { visualizer } from "@/libs/electron";
import { VISUALIZER_OUTPUT_FPS, VISUALIZER_OUTPUT_SIZE } from "@/constants";
import {
  clampCropToImage,
  cropStateToValues,
  defaultCrop,
} from "@/libs/visualizer/crop";
import type {
  VisualizerCrop,
  VisualizerOptions,
  VisualizerProgressEvent,
  VisualizerStartResult,
} from "@/types/local";

const DEFAULT_OPTIONS: VisualizerOptions = {
  size: VISUALIZER_OUTPUT_SIZE,
  fps: VISUALIZER_OUTPUT_FPS,
  durationSec: 30,
  crf: 18,
  useGpu: true,
};

function createJobId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `job-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

interface UseVisualizerParams {
  songId: string;
  isOpen: boolean;
}

export interface UseVisualizerResult {
  isLoading: boolean;
  error: string | null;
  available: boolean;
  previewUrl: string | null;
  needsImage: boolean;
  title: string;
  author: string;
  crop: VisualizerCrop;
  setCrop: (crop: VisualizerCrop) => void;
  imageSize: { width: number; height: number } | null;
  setImageSize: (size: { width: number; height: number } | null) => void;
  imageOverridePath: string | null;
  selectImage: () => Promise<void>;
  options: VisualizerOptions;
  setOptions: (patch: Partial<VisualizerOptions>) => void;
  isGenerating: boolean;
  progress: VisualizerProgressEvent | null;
  result: VisualizerStartResult | null;
  start: () => Promise<VisualizerStartResult | null>;
  cancel: () => Promise<void>;
  resetResult: () => void;
}

export default function useVisualizer({
  songId,
  isOpen,
}: UseVisualizerParams): UseVisualizerResult {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [available, setAvailable] = useState(true);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [needsImage, setNeedsImage] = useState(false);
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [crop, setCrop] = useState<VisualizerCrop>(defaultCrop);
  const [imageSize, setImageSizeState] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [imageOverridePath, setImageOverridePath] = useState<string | null>(
    null,
  );
  const [options, setOptionsState] =
    useState<VisualizerOptions>(DEFAULT_OPTIONS);
  const [isGenerating, setIsGenerating] = useState(false);
  const [progress, setProgress] = useState<VisualizerProgressEvent | null>(null);
  const [result, setResult] = useState<VisualizerStartResult | null>(null);
  const jobIdRef = useRef<string | null>(null);
  const isOpenRef = useRef(isOpen);

  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  const setOptions = useCallback((patch: Partial<VisualizerOptions>) => {
    setOptionsState((prev) => ({ ...prev, ...patch }));
  }, []);

  const setImageSize = useCallback(
    (size: { width: number; height: number } | null) => {
      setImageSizeState((prev) => {
        if (prev === size) return prev;
        if (
          prev &&
          size &&
          prev.width === size.width &&
          prev.height === size.height
        ) {
          return prev;
        }
        return size;
      });
      if (size && size.width > 0 && size.height > 0) {
        setCrop((prev) => {
          const next = clampCropToImage(prev, size.width, size.height);
          if (
            prev.centerX === next.centerX &&
            prev.centerY === next.centerY &&
            prev.scale === next.scale
          ) {
            return prev;
          }
          return next;
        });
      }
    },
    [],
  );

  const resetResult = useCallback(() => {
    setResult(null);
    setProgress(null);
  }, []);

  // 曲が変わったらプレビューとクロップを準備する
  useEffect(() => {
    if (!isOpen || !songId) return;
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    setResult(null);
    setProgress(null);
    setPreviewUrl(null);
    setNeedsImage(false);
    setTitle("");
    setAuthor("");
    setImageOverridePath(null);
    setImageSize(null);
    setCrop(defaultCrop());
    setOptionsState(DEFAULT_OPTIONS);
    setAvailable(true);

    visualizer
      .prepare(songId)
      .then((res) => {
        if (cancelled) return;
        if (!res.success) {
          setError(res.error ?? "ビジュアライザーの準備に失敗しました");
          setAvailable(false);
          return;
        }
        setPreviewUrl(res.previewUrl ?? null);
        setNeedsImage(Boolean(res.needsImage) || !res.previewUrl);
        setTitle(res.title ?? "");
        setAuthor(res.author ?? "");
        setAvailable(res.available !== false);
        setCrop(res.savedCrop ?? res.defaultCrop ?? defaultCrop());
        setOptionsState(
          res.savedOptions
            ? {
                ...DEFAULT_OPTIONS,
                ...res.savedOptions,
                size: VISUALIZER_OUTPUT_SIZE,
                fps: VISUALIZER_OUTPUT_FPS,
              }
            : DEFAULT_OPTIONS,
        );
        if (res.available === false) {
          setError(res.error ?? "動画生成エンジンが見つかりません");
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : "ビジュアライザーの準備に失敗しました",
        );
        setAvailable(false);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, setImageSize, songId]);

  // 進捗イベントを購読する
  useEffect(() => {
    if (!isOpen) return;
    const unsubscribe = visualizer.onProgress((event) => {
      if (event.songId !== songId) return;
      setProgress(event);
    });
    return unsubscribe;
  }, [isOpen, songId]);

  // モーダルが閉じられたら実行中ジョブをキャンセルし生成状態をリセットする
  useEffect(() => {
    if (isOpen) return;
    const jobId = jobIdRef.current;
    if (jobId) {
      jobIdRef.current = null;
      void visualizer.cancel(jobId);
    }
    setResult(null);
    setProgress(null);
    setIsGenerating(false);
  }, [isOpen]);

  // コンポーネントアンマウント時も実行中ジョブをキャンセルして E_BUSY 残留を防ぐ
  useEffect(() => {
    return () => {
      const jobId = jobIdRef.current;
      if (jobId) {
        jobIdRef.current = null;
        void visualizer.cancel(jobId);
      }
    };
  }, []);

  const selectImage = useCallback(async () => {
    const res = await visualizer.selectImage();
    if (res.canceled || !res.path || !res.previewUrl) {
      if (res.error) setError(res.error);
      return;
    }
    setImageOverridePath(res.path);
    setPreviewUrl(res.previewUrl);
    setNeedsImage(false);
    setImageSize(null);
    setCrop(defaultCrop());
    setError(null);
  }, [setImageSize]);

  const start = useCallback(async (): Promise<VisualizerStartResult | null> => {
    if (!previewUrl) {
      setError("背景画像がありません。画像を選択してください。");
      return null;
    }
    if (!imageSize) {
      setError("画像の読み込みが完了していません。少し待ってから再試行してください。");
      return null;
    }
    if (!available) {
      setError("動画生成エンジンが利用できません。");
      return null;
    }
    if (isGenerating) return null;

    const jobId = createJobId();
    jobIdRef.current = jobId;
    setIsGenerating(true);
    setResult(null);
    setProgress(null);
    setError(null);

    const cropValues = cropStateToValues(
      crop,
      imageSize.width,
      imageSize.height,
    );

    try {
      const res = await visualizer.start({
        jobId,
        songId,
        imageOverridePath: imageOverridePath ?? undefined,
        crop,
        cropValues,
        options,
      });
      if (isOpenRef.current) {
        setResult(res);
      }
      return res;
    } catch (err) {
      const res: VisualizerStartResult = {
        success: false,
        code: "E_INTERNAL",
        error:
          err instanceof Error
            ? err.message
            : "生成中にエラーが発生しました",
      };
      if (isOpenRef.current) {
        setResult(res);
      }
      return res;
    } finally {
      if (jobIdRef.current === jobId) {
        setIsGenerating(false);
        jobIdRef.current = null;
      }
    }
  }, [
    available,
    crop,
    imageOverridePath,
    imageSize,
    isGenerating,
    options,
    previewUrl,
    songId,
  ]);

  const cancel = useCallback(async () => {
    const jobId = jobIdRef.current;
    if (!jobId) return;
    await visualizer.cancel(jobId);
  }, []);

  return useMemo(
    () => ({
      isLoading,
      error,
      available,
      previewUrl,
      needsImage,
      title,
      author,
      crop,
      setCrop,
      imageSize,
      setImageSize,
      imageOverridePath,
      selectImage,
      options,
      setOptions,
      isGenerating,
      progress,
      result,
      start,
      cancel,
      resetResult,
    }),
    [
      isLoading,
      error,
      available,
      previewUrl,
      needsImage,
      title,
      author,
      crop,
      imageSize,
      setImageSize,
      imageOverridePath,
      selectImage,
      options,
      setOptions,
      isGenerating,
      progress,
      result,
      start,
      cancel,
      resetResult,
    ],
  );
}
