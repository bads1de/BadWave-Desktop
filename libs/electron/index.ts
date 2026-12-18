import {
  isElectron,
  getAppVersion,
  getPlatform,
  isNetworkError,
  invokeOr,
} from "./common";
import { windowControls } from "./window";
import { store } from "./store";
import { mediaControls } from "./media";
import { ipc } from "./ipc";
import { offline, OfflineSong, SongDownloadPayload } from "./offline";
import { dev } from "./dev";
import { cache } from "./cache";
import { auth } from "./auth";
import { miniPlayer, MiniPlayerSong, MiniPlayerState } from "./miniPlayer";
import { checkLocalFileExists } from "./files";
import { visualizer } from "./visualizer";

/**
 * Electronの機能をまとめたオブジェクト
 */
export const electronAPI = {
  isElectron,
  getAppVersion,
  getPlatform,
  windowControls,
  store,
  mediaControls,
  ipc,
  offline,
  dev,
  cache,
  auth,
  miniPlayer,
  visualizer,
  checkLocalFileExists,
};

// 個別のエクスポートも提供
export {
  isElectron,
  getAppVersion,
  getPlatform,
  isNetworkError,
  invokeOr,
  windowControls,
  store,
  mediaControls,
  ipc,
  offline,
  dev,
  cache,
  auth,
  miniPlayer,
  visualizer,
  checkLocalFileExists,
};

// 型のエクスポート
export type {
  OfflineSong,
  SongDownloadPayload,
  MiniPlayerSong,
  MiniPlayerState,
};
