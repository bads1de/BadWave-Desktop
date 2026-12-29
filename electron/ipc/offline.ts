import { CHANNELS } from "../channels";
import { ipcMain, app } from "electron";
import fs from "fs";
import path from "path";
import { toLocalPath } from "../utils";
import { getDb } from "../db/client";
import { songs } from "../db/schema";
import { eq, isNotNull } from "drizzle-orm";
import type { SongDownloadPayload } from "../../types/local";
import { validateInput, songDownloadPayloadSchema, songIdSchema } from "../lib/ipc-validate";
import { getErrorMessage } from "../lib/error";
import { isLocalSongId, extractFilePathFromLocalId } from "../lib/song-id";
import {
  ALLOWED_MEDIA_EXTENSIONS,
  SUPPORTED_AUDIO_EXTENSIONS,
  SUPPORTED_IMAGE_EXTENSIONS,
} from "../constants";
import { assertAllowedMediaPath, hasPathTraversal } from "../lib/path-guard";
import { downloadToFile } from "../lib/download";

const ALLOWED_AUDIO_EXT_SET = new Set(SUPPORTED_AUDIO_EXTENSIONS);
const ALLOWED_IMAGE_EXT_SET = new Set(SUPPORTED_IMAGE_EXTENSIONS);
const ALLOWED_MEDIA_EXT_SET = new Set(ALLOWED_MEDIA_EXTENSIONS);

/**
 * offline_storage 配下かつトラバーサル・非許可拡張子を含まない削除対象パスか検証する
 */
function isSafeOfflineDeletePath(filePath: string, offlineDir: string): boolean {
  if (!filePath || hasPathTraversal(filePath)) {
    return false;
  }
  const ext = path.extname(filePath).toLowerCase();
  if (!ALLOWED_MEDIA_EXT_SET.has(ext)) {
    return false;
  }
  const resolvedBase = path.resolve(offlineDir);
  const resolvedTarget = path.resolve(filePath);
  const relative = path.relative(resolvedBase, resolvedTarget);
  return (
    relative.length > 0 &&
    !relative.startsWith("..") &&
    !path.isAbsolute(relative)
  );
}

export const setupOfflineDownloadHandlers = () => {
  const db = getDb();

  // 楽曲のダウンロードリクエストを処理
  ipcMain.handle(CHANNELS.DOWNLOAD_SONG, async (event, rawSong: unknown) => {
    // ペイロード全体をZodで検証 (SSRF + ID/長さ制限)
    const song = validateInput(
      songDownloadPayloadSchema,
      rawSong,
      CHANNELS.DOWNLOAD_SONG,
    ) as SongDownloadPayload;
    const songId = song.id;

    try {
      // 1. パスの準備
      const userDataPath = app.getPath("userData");
      const offlineDir = path.join(userDataPath, "offline_storage");
      const songsDir = path.join(offlineDir, "songs");
      const imagesDir = path.join(offlineDir, "images");

      // ディレクトリが存在することを確認
      await fs.promises.mkdir(songsDir, { recursive: true });
      await fs.promises.mkdir(imagesDir, { recursive: true });

      // URLから拡張子を取得（allowlist外・取得失敗時はfallbackを返す）
      const getExtension = (
        url: string,
        fallback: string,
        allowed: Set<string>,
      ) => {
        let ext = "";
        try {
          const urlObj = new URL(url);
          ext = path.extname(urlObj.pathname).toLowerCase();
        } catch {
          const match = url.match(/\.([a-z0-9]+)(?:[\?#]|$)/i);
          ext = match ? `.${match[1].toLowerCase()}` : "";
        }
        return allowed.has(ext) ? ext : fallback;
      };

      // ローカル保存用のファイル名とパスを決定
      const songExt = getExtension(
        song.song_path,
        ".mp3",
        ALLOWED_AUDIO_EXT_SET,
      );
      const imageExt = song.image_path
        ? getExtension(song.image_path, ".jpg", ALLOWED_IMAGE_EXT_SET)
        : ".jpg";

      const localSongFilename = `${songId}${songExt}`;
      const localImageFilename = `${songId}${imageExt}`;

      const localSongPath = path.join(songsDir, localSongFilename);
      const localImagePath = path.join(imagesDir, localImageFilename);

      // 2. ファイルをダウンロード (HTTP/HTTPS両対応・リダイレクト追従)
      const downloadTasks = [downloadToFile(song.song_path, localSongPath)];

      let finalLocalImagePath: string | null = null;
      if (song.image_path) {
        downloadTasks.push(
          downloadToFile(song.image_path, localImagePath).then(() => {
            finalLocalImagePath = `badwave://file/${encodeURIComponent(localImagePath)}`;
          }),
        );
      }

      await Promise.all(downloadTasks);

      // 3. メタデータをSQLiteに保存 (Upsert)
      const songRecord = {
        id: song.id,
        userId: song.userId,
        title: song.title,
        author: song.author,

        // ローカルパス (独自のプロトコル形式)
        songPath: `badwave://file/${encodeURIComponent(localSongPath)}`,
        imagePath: finalLocalImagePath,

        // 元のリモートURL (再ダウンロードなどの参照用)
        originalSongPath: song.song_path,
        originalImagePath: song.image_path,
        originalVideoPath: song.video_path,

        duration: song.duration,
        genre: song.genre,
        lyrics: song.lyrics,

        createdAt: song.created_at,
        downloadedAt: new Date(),
      };

      await db.insert(songs).values(songRecord).onConflictDoUpdate({
        target: songs.id,
        set: songRecord,
      });

      return { success: true, localPath: songRecord.songPath };
    } catch (error) {
      return { success: false, error: getErrorMessage(error) };
    }
  });

  // オフラインステータスの確認
  // ローカル曲ID (`local_` + base64url) も受け付ける
  ipcMain.handle(CHANNELS.CHECK_OFFLINE_STATUS, async (_, rawSongId: string) => {
    const songId = validateInput(songIdSchema, rawSongId, CHANNELS.CHECK_OFFLINE_STATUS);
    try {
      // ライブラリのローカルファイル (`local_` で始まる) は DB に無く、
      // ID からパスを復元して存在確認する
      if (isLocalSongId(songId)) {
        const filePath = extractFilePathFromLocalId(songId);
        if (!filePath) {
          return { isDownloaded: false };
        }
        assertAllowedMediaPath(filePath);
        const exists = await fs.promises
          .stat(filePath)
          .then((s) => s.isFile())
          .catch(() => false);
        return {
          isDownloaded: exists,
          localPath: exists ? filePath : undefined,
        };
      }

      const result = await db.query.songs.findFirst({
        where: eq(songs.id, songId),
        columns: {
          songPath: true,
          imagePath: true,
          videoPath: true,
        },
      });

      // レコードが存在し、かつローカルパスが設定されていればダウンロード済みとみなす
      const isDownloaded = !!(result && result.songPath);
      return {
        isDownloaded,
        localPath: result?.songPath || undefined,
        localImagePath: result?.imagePath || undefined,
        localVideoPath: result?.videoPath || undefined,
      };
    } catch (error) {
      console.error("Failed to check offline status:", error);
      return { isDownloaded: false };
    }
  });

  // すべてのオフライン楽曲（ダウンロード済み）を取得
  ipcMain.handle(CHANNELS.GET_OFFLINE_SONGS, async () => {
    try {
      // 実際にファイルがダウンロードされている楽曲のみを抽出
      const offlineSongs = await db.query.songs.findMany({
        where: isNotNull(songs.songPath),
      });

      // レンダラープロセスが期待する Song 型に変換して返す
      return offlineSongs.map((song) => ({
        id: song.id,
        user_id: song.userId,
        title: song.title,
        author: song.author,
        song_path: song.songPath,
        image_path: song.imagePath,
        video_path: song.originalVideoPath,
        original_song_path: song.originalSongPath,
        original_image_path: song.originalImagePath,
        original_video_path: song.originalVideoPath,
        local_song_path: song.songPath,
        local_image_path: song.imagePath,
        local_video_path: song.videoPath,
        duration: song.duration,
        genre: song.genre,
        lyrics: song.lyrics,
        created_at: song.createdAt,
        downloaded_at: song.downloadedAt,
        is_downloaded: true,
      }));
    } catch (error) {
      console.error("[IPC] Failed to get offline songs:", error);
      return [];
    }
  });

  // オフライン楽曲の削除 (ファイルとDBレコードの両方を削除)
  ipcMain.handle(CHANNELS.DELETE_OFFLINE_SONG, async (_, rawSongId: string) => {
    const songId = validateInput(songIdSchema, rawSongId, CHANNELS.DELETE_OFFLINE_SONG);
    try {
      // 1. ファイルパスを取得するためにレコードを確認
      const songRecord = await db.query.songs.findFirst({
        where: eq(songs.id, songId),
      });

      if (!songRecord) {
        return { success: false, error: "Song not found" };
      }

      // 2. offline_storage 配下の安全なファイルのみ削除
      const offlineDir = path.join(app.getPath("userData"), "offline_storage");
      const candidatePaths: string[] = [];

      if (songRecord.songPath) {
        candidatePaths.push(toLocalPath(songRecord.songPath));
      }

      if (songRecord.imagePath) {
        candidatePaths.push(toLocalPath(songRecord.imagePath));
      }
      if (songRecord.videoPath) {
        candidatePaths.push(toLocalPath(songRecord.videoPath));
      }

      const filesToDelete = candidatePaths.filter((filePath) => {
        if (!isSafeOfflineDeletePath(filePath, offlineDir)) {
          console.warn(
            `[IPC] Skipped unsafe offline file deletion: ${filePath}`,
          );
          return false;
        }
        return true;
      });

      // 実際のファイルを並列削除 (存在しない場合はスキップ)
      await Promise.allSettled(
        filesToDelete.map((filePath) => fs.promises.unlink(filePath)),
      );

      // 3. メタデータおよび playlist_songs / liked_songs 関連を保持したままローカルパスのみクリア
      await db
        .update(songs)
        .set({
          songPath: null,
          imagePath: null,
          videoPath: null,
          downloadedAt: null,
        })
        .where(eq(songs.id, songId));

      return { success: true };
    } catch (error) {
      console.error(`[IPC] Failed to delete offline song ${songId}:`, error);
      return { success: false, error: getErrorMessage(error) };
    }
  });
};
