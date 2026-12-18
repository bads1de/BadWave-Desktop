import { isElectron } from "./common";
import type {
  VisualizerOpenOutputMode,
  VisualizerPrepareResult,
  VisualizerProgressEvent,
  VisualizerStartRequest,
  VisualizerStartResult,
} from "@/types/local";

const NOT_ELECTRON = "Electron環境ではありません";

const safeInvoke = async <T>(
  fn: () => Promise<T>,
  fallback: T,
  errorMessage: string,
): Promise<T> => {
  if (!isElectron()) {
    return fallback;
  }
  try {
    return await fn();
  } catch (error) {
    console.error(`${errorMessage}:`, error);
    return fallback;
  }
};

/**
 * ビジュアライザー動画の IPC ラッパー
 */
export const visualizer = {
  prepare: (songId: string) =>
    safeInvoke<VisualizerPrepareResult>(
      () => window.electron.visualizer.prepare(songId),
      { success: false, error: NOT_ELECTRON },
      "ビジュアライザーの準備に失敗",
    ),

  start: (request: VisualizerStartRequest) =>
    safeInvoke<VisualizerStartResult>(
      () => window.electron.visualizer.start(request),
      { success: false, error: NOT_ELECTRON },
      "ビジュアライザーの生成開始に失敗",
    ),

  cancel: (jobId: string) =>
    safeInvoke(
      () => window.electron.visualizer.cancel(jobId),
      { success: false, error: NOT_ELECTRON },
      "ビジュアライザーのキャンセルに失敗",
    ),

  openOutput: (outputPath: string, mode?: VisualizerOpenOutputMode) =>
    safeInvoke(
      () => window.electron.visualizer.openOutput(outputPath, mode),
      { success: false, error: NOT_ELECTRON },
      "出力フォルダを開けませんでした",
    ),

  selectImage: () =>
    safeInvoke(
      () => window.electron.visualizer.selectImage(),
      { canceled: true, error: NOT_ELECTRON },
      "画像の選択に失敗",
    ),

  onProgress: (callback: (event: VisualizerProgressEvent) => void) => {
    if (!isElectron()) {
      return () => {};
    }
    return window.electron.visualizer.onProgress(callback);
  },
};

export type {
  VisualizerOpenOutputMode,
  VisualizerPrepareResult,
  VisualizerProgressEvent,
  VisualizerStartRequest,
  VisualizerStartResult,
};
