import { CHANNELS } from "../channels";
import { ipcMain } from "electron";
import * as fs from "fs";
import * as path from "path";
import * as mm from "music-metadata";
import store from "../lib/store";
import { debugLog } from "../utils";
import { sendToMainWindow } from "../lib/window-manager";
import { validateInput, filePathSchema, scanLibrarySchema } from "../lib/ipc-validate";
import {
  isDirectoryAllowed,
  isSameDirectoryPath,
  isPathInsideAllowedDirectories,
  isPathInsideDirectory,
} from "../lib/allowed-directories";
import { hasPathTraversal } from "../lib/path-guard";
import { MusicLibrary, FileMetadata } from "../../types/local";
import { getErrorMessage } from "../lib/error";
import { SUPPORTED_AUDIO_EXTENSIONS, ELECTRON_STORE_KEYS } from "../constants";
import { scanMusicLibrary, sanitizeFileMetadata } from "../lib/library-scan";
import type { ScanProgress } from "../lib/library-scan";

export type { ScanProgress } from "../lib/library-scan";

// サポートされている音声ファイルの拡張子
const AUDIO_EXTENSION_SET = new Set(SUPPORTED_AUDIO_EXTENSIONS);

function isSupportedAudioFile(fileName: string): boolean {
  return AUDIO_EXTENSION_SET.has(path.extname(fileName).toLowerCase());
}

// 音楽ライブラリのデータを保存するためのストアキー
const MUSIC_LIBRARY_KEY = ELECTRON_STORE_KEYS.MUSIC_LIBRARY;
const MUSIC_LIBRARY_LAST_SCAN_KEY = ELECTRON_STORE_KEYS.MUSIC_LIBRARY_LAST_SCAN;

type PendingMetadataUpdate = {
  metadata: FileMetadata;
  lastModified: number;
};

const pendingMetadataUpdates: Map<string, PendingMetadataUpdate> = new Map();
let saveTimeout: NodeJS.Timeout | null = null;

const getSavedLibrary = (): MusicLibrary | undefined =>
  store.get(MUSIC_LIBRARY_KEY) as MusicLibrary | undefined;

const clearSaveTimeout = (): void => {
  if (saveTimeout) {
    clearTimeout(saveTimeout);
    saveTimeout = null;
  }
};

/**
 * 保留中のメタデータ更新を即時ストアへ反映する（アプリ終了時フラッシュ用）。
 * 返却済みストアオブジェクトは破壊変更せず、別ディレクトリの古い更新は混入させない。
 */
export function flushPendingLibrarySaves(): void {
  clearSaveTimeout();

  if (pendingMetadataUpdates.size === 0) {
    return;
  }

  try {
    const savedLibrary = getSavedLibrary();
    if (savedLibrary) {
      const nextFiles: MusicLibrary["files"] = { ...savedLibrary.files };
      let updatedCount = 0;

      pendingMetadataUpdates.forEach((update, filePath) => {
        const hasExistingEntry = Object.prototype.hasOwnProperty.call(
          nextFiles,
          filePath,
        );
        const belongsToSavedDir = savedLibrary.directoryPath
          ? isPathInsideDirectory(filePath, savedLibrary.directoryPath)
          : false;

        if (!hasExistingEntry && !belongsToSavedDir) {
          return;
        }

        const existing = nextFiles[filePath];
        const nextEntry = {
          ...existing,
          metadata: update.metadata,
          lastModified: update.lastModified,
        };
        delete nextEntry.error;
        nextFiles[filePath] = nextEntry;
        updatedCount += 1;
      });

      if (updatedCount > 0) {
        store.set(MUSIC_LIBRARY_KEY, {
          ...savedLibrary,
          files: nextFiles,
        });
        debugLog(`[Store] メタデータを保存: ${updatedCount}件`);
      }
    }
  } catch (error: unknown) {
    debugLog("[Error] 保留中のライブラリ保存に失敗:", error);
  } finally {
    pendingMetadataUpdates.clear();
  }
}

const debouncedSaveLibrary = (): void => {
  clearSaveTimeout();
  saveTimeout = setTimeout(() => {
    flushPendingLibrarySaves();
  }, 1000); // 1秒間の遅延でバッチ保存
};

/**
 * スキャン進捗をフロントエンドに送信するヘルパー関数
 */
function sendScanProgress(progress: ScanProgress) {
  sendToMainWindow(CHANNELS.SCAN_PROGRESS, progress);
}

export function setupLibraryHandlers() {

  // 指定されたフォルダ内のMP3ファイルをスキャン（永続化対応版）
  ipcMain.handle(
    CHANNELS.SCAN_MP3_FILES,
    async (_, rawDirectoryPath: string, rawForceFullScan: boolean = false) => {
      try {
        const [directoryPath, forceFullScan] = validateInput(
          scanLibrarySchema,
          [rawDirectoryPath, rawForceFullScan],
          CHANNELS.SCAN_MP3_FILES,
        );

        // 前回のスキャン結果を取得
        const savedLibrary = getSavedLibrary();
        const savedDirectoryPath = savedLibrary?.directoryPath;

        // ダイアログで選択済み、または保存済みライブラリのディレクトリのみ許可する
        const isAllowed =
          isDirectoryAllowed(directoryPath) ||
          (savedDirectoryPath
            ? isSameDirectoryPath(savedDirectoryPath, directoryPath)
            : false);

        if (!isAllowed) {
          debugLog(
            `[Scan] 許可されていないディレクトリのスキャンを拒否: ${directoryPath}`
          );
          return { error: "Directory is not allowed" };
        }

        const isSameDirectory = savedDirectoryPath
          ? isSameDirectoryPath(savedDirectoryPath, directoryPath)
          : false;

        // 差分スキャンを行うかどうかを決定
        const shouldPerformDiffScan = isSameDirectory && !forceFullScan;

        debugLog(
          `[Scan] スキャン開始: ${directoryPath} (差分スキャン: ${shouldPerformDiffScan})`
        );

        // スキャン本体は純粋関数に委譲する（進捗は scanning / analyzing を通知）
        const result = await scanMusicLibrary(directoryPath, savedLibrary, {
          forceFullScan,
          onProgress: sendScanProgress,
        });

        // スキャン中に到着した同一ファイル・同一更新日時の保留メタデータだけマージし、
        // 古いディレクトリや削除済み・再変更済みファイルの保留更新は破棄する
        const nextFiles: MusicLibrary["files"] = { ...result.currentLibrary.files };
        pendingMetadataUpdates.forEach((update, filePath) => {
          const scannedEntry = nextFiles[filePath];
          if (scannedEntry && scannedEntry.lastModified === update.lastModified) {
            const mergedEntry = {
              ...scannedEntry,
              metadata: update.metadata,
            };
            delete mergedEntry.error;
            nextFiles[filePath] = mergedEntry;
          }
        });
        clearSaveTimeout();
        pendingMetadataUpdates.clear();

        // スキャン結果をストアに保存
        store.set(MUSIC_LIBRARY_KEY, {
          ...result.currentLibrary,
          files: nextFiles,
        });
        store.set(MUSIC_LIBRARY_LAST_SCAN_KEY, new Date().toISOString());

        debugLog(
          `[Scan] スキャン完了: 新規=${result.scanInfo.newFiles.length}, 変更=${result.scanInfo.modifiedFiles.length}, 変更なし=${result.scanInfo.unchangedFiles.length}, 削除=${result.scanInfo.deletedFiles.length}`
        );

        // 進捗: スキャン完了
        sendScanProgress({
          phase: "complete",
          current: result.files.length,
          total: result.files.length,
          message: `スキャン完了: ${result.files.length}ファイルを処理しました`,
        });

        // スキャン結果を返す (キャッシュ済みメタデータも含む)
        return {
          files: result.files,
          filesWithMetadata: result.filesWithMetadata,
          scanInfo: result.scanInfo,
        };
      } catch (error: unknown) {
        debugLog(
          `[Error] MP3ファイルのスキャンに失敗: ${rawDirectoryPath}`,
          error
        );
        return { error: getErrorMessage(error) };
      }
    }
  );

  // 保存されている音楽ライブラリデータを取得
  ipcMain.handle(CHANNELS.GET_SAVED_MUSIC_LIBRARY, async () => {
    try {
      const savedLibrary = getSavedLibrary();
      const lastScan = store.get(MUSIC_LIBRARY_LAST_SCAN_KEY) as
        | string
        | undefined;

      if (!savedLibrary) {
        return { exists: false };
      }

      // ディレクトリが存在するか確認
      let directoryExists = false;
      try {
        await fs.promises.access(savedLibrary.directoryPath);
        directoryExists = true;
      } catch (e) {
        // ディレクトリが存在しない場合
        directoryExists = false;
      }

      return {
        exists: true,
        directoryPath: savedLibrary.directoryPath,
        fileCount: Object.keys(savedLibrary.files).length,
        lastScan,
        directoryExists,
      };
    } catch (error: unknown) {
      debugLog(`[Error] 保存された音楽ライブラリの取得に失敗:`, error);
      return { error: getErrorMessage(error) };
    }
  });

  // キャッシュ済みのファイルリスト+メタデータを取得（スキャンなし）
  // ページ遷移時の高速ロード用
  ipcMain.handle(CHANNELS.GET_CACHED_FILES_WITH_METADATA, async () => {
    try {
      const savedLibrary = getSavedLibrary();
      const lastScan = store.get(MUSIC_LIBRARY_LAST_SCAN_KEY) as
        | string
        | undefined;

      if (!savedLibrary || Object.keys(savedLibrary.files).length === 0) {
        return { exists: false, files: [] };
      }

      // キャッシュ済みのファイルリスト+メタデータを構築
      const filesWithMetadata = Object.entries(savedLibrary.files).map(
        ([filePath, fileInfo]) => ({
          path: filePath,
          metadata: fileInfo.metadata
            ? sanitizeFileMetadata(fileInfo.metadata)
            : null,
          lastModified: fileInfo.lastModified ?? null,
        })
      );

      return {
        exists: true,
        directoryPath: savedLibrary.directoryPath,
        files: filesWithMetadata,
        lastScan,
      };
    } catch (error: unknown) {
      debugLog(`[Error] キャッシュ済みファイルの取得に失敗:`, error);
      return { error: getErrorMessage(error), exists: false, files: [] };
    }
  });

  // MP3ファイルのメタデータを取得
  // 注意: このハンドラーは個別のファイルに対して呼ばれるため、
  // ストアへの書き込みは遅延させてバッチ処理する
  ipcMain.handle(CHANNELS.GET_MP3_METADATA, async (_, rawFilePath: string) => {
    // パストラバーサル対策: 絶対パスのみ許可、長さ制限
    const filePath = validateInput(
      filePathSchema,
      rawFilePath,
      CHANNELS.GET_MP3_METADATA,
    );

    if (hasPathTraversal(filePath)) {
      return { error: "Path traversal is not allowed" };
    }

    // 拡張子チェック: サポートされている音声ファイルのみ
    if (!isSupportedAudioFile(filePath)) {
      return { error: "Unsupported file extension" };
    }

    try {
      // 保存されているライブラリデータを取得
      const savedLibrary = getSavedLibrary();
      const savedDirectoryPath = savedLibrary?.directoryPath;

      // 許可されたミュージックディレクトリ配下のファイルのみ許可
      const isAllowedFile =
        isPathInsideAllowedDirectories(filePath) ||
        (savedDirectoryPath
          ? isPathInsideDirectory(filePath, savedDirectoryPath)
          : false);

      if (!isAllowedFile) {
        return { error: "File path is outside allowed music directory" };
      }

      // ファイルの最終更新日時を取得
      const stats = await fs.promises.stat(filePath);
      const lastModified = stats.mtimeMs;

      // 保存されているメタデータがあり、ファイルが変更されていない場合は保存されているメタデータを返す
      if (
        savedLibrary &&
        savedLibrary.files[filePath] &&
        savedLibrary.files[filePath].metadata &&
        savedLibrary.files[filePath].lastModified === lastModified
      ) {
        return {
          metadata: sanitizeFileMetadata(savedLibrary.files[filePath].metadata),
          fromCache: true,
        };
      }

      // メタデータを取得（埋め込みカバーアートのデコード・保持をスキップ）
      const rawMetadata = await mm.parseFile(filePath, { skipCovers: true });
      const metadata = sanitizeFileMetadata(rawMetadata);

      // ペンディングキューに追加（即座に保存しない）
      pendingMetadataUpdates.set(filePath, { metadata, lastModified });

      // 遅延保存をスケジュール
      debouncedSaveLibrary();

      return { metadata, fromCache: false };
    } catch (error: unknown) {
      debugLog(`[Error] メタデータの取得に失敗: ${filePath}`, error);
      const message = getErrorMessage(error);

      // 同一ファイルの古い成功保留が後追いでエラーを上書きしないよう破棄する
      pendingMetadataUpdates.delete(filePath);
      if (pendingMetadataUpdates.size === 0) {
        clearSaveTimeout();
      }

      // エラー情報をライブラリデータに保存（元オブジェクトは破壊変更しない）
      const savedLibrary = getSavedLibrary();
      if (savedLibrary && savedLibrary.files[filePath]) {
        store.set(MUSIC_LIBRARY_KEY, {
          ...savedLibrary,
          files: {
            ...savedLibrary.files,
            [filePath]: {
              ...savedLibrary.files[filePath],
              error: message,
            },
          },
        });
      }

      return { error: message };
    }
  });
}
