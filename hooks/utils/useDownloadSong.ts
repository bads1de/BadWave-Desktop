"use client";

import { useState, useEffect } from "react";
import { getErrorMessage } from "@/libs/utils/error";
import { Song } from "@/types";
import toast from "react-hot-toast";

import { electronAPI } from "@/libs/electron/index";
import { isLocalSongId } from "@/libs/songUtils";
import { ERROR_MESSAGES } from "@/constants/errorMessages";

interface UseDownloadSongResult {
  download: () => Promise<void>;
  remove: () => Promise<void>;
  isDownloading: boolean;
  isDownloaded: boolean;
  error: string | null;
}

/**
 * 曲のダウンロード機能を管理するフック
 *
 * Phase 2で実装したオフラインIPCを使用し、曲のダウンロードとDBへの保存を行います。
 *
 * @param song 対象の曲オブジェクト
 */
const useDownloadSong = (song: Song | null): UseDownloadSongResult => {
  const [isDownloading, setIsDownloading] = useState(false);
  /* is_downloaded プロパティが存在する場合はそれを初期値として使用 */
  const [isDownloaded, setIsDownloaded] = useState(
    song?.is_downloaded ?? (song ? isLocalSongId(song.id) : false),
  );
  const [error, setError] = useState<string | null>(null);

  const songId = song?.id;
  const isDownloadedFlag = song?.is_downloaded;

  // マウント時と曲ID/is_downloaded変更時にステータスを確認
  // SQLite由来の is_downloaded (boolean) が確定している場合は IPC をスキップする
  useEffect(() => {
    let cancelled = false;

    if (!songId) {
      setIsDownloaded(false);
      return;
    }

    // ライブラリのローカルファイルはダウンロード概念外
    if (isLocalSongId(songId)) {
      setIsDownloaded(true);
      return;
    }

    if (typeof isDownloadedFlag === "boolean") {
      setIsDownloaded(isDownloadedFlag);
      return;
    }

    if (!electronAPI.isElectron()) {
      setIsDownloaded(false);
      return;
    }

    (async () => {
      try {
        const { isDownloaded: status } =
          await electronAPI.offline.checkStatus(songId);
        if (!cancelled) {
          setIsDownloaded(status);
        }
      } catch (err) {
        console.error("Failed to check offline status:", err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [songId, isDownloadedFlag]);

  /**
   * ダウンロードを実行
   * 新しいオフラインIPCを使用してファイルをダウンロードし、DBに保存
   */
  const download = async () => {
    if (!song || !song.song_path || isDownloaded) return;

    setIsDownloading(true);
    setError(null);

    try {
      if (!electronAPI.isElectron()) {
        throw new Error(ERROR_MESSAGES.NO_DOWNLOAD_ENVIRONMENT);
      }

      // SongDownloadPayload形式に変換
      const payload = {
        id: song.id,
        userId: song.user_id,
        title: song.title,
        author: song.author,
        song_path: song.song_path,
        image_path: song.image_path,
        duration: song.duration,
        genre: song.genre,
        lyrics: song.lyrics,
        created_at: song.created_at,
      };

      const result = await electronAPI.offline.downloadSong(payload);

      if (result.success) {
        setIsDownloaded(true);
        toast.success("ダウンロードが完了しました");
      } else {
        throw new Error(result.error || ERROR_MESSAGES.DOWNLOAD_FAILED);
      }
    } catch (err) {
      const message = getErrorMessage(err, "ダウンロード中にエラーが発生しました");
      setError(message);
      toast.error(message);
      console.error(err);
      throw err; // テストでの検証用に再スロー
    } finally {
      setIsDownloading(false);
    }
  };

  /**
   * ダウンロード済みファイルを削除
   * 新しいオフラインIPCを使用してファイルとDBレコードの両方を削除
   */
  const remove = async () => {
    if (!song || !isDownloaded) return;

    try {
      if (!electronAPI.isElectron()) {
        throw new Error("Electron APIが見つかりません");
      }

      const result = await electronAPI.offline.deleteSong(song.id);

      if (result.success) {
        setIsDownloaded(false);
        toast.success("オフラインデータを削除しました");
      } else {
        throw new Error(result.error || ERROR_MESSAGES.DOWNLOAD_DELETE_FAILED);
      }
    } catch (err) {
      const message = getErrorMessage(err, "削除中にエラーが発生しました");
      toast.error(message);
      console.error(err);
    }
  };

  return {
    download,
    remove,
    isDownloading,
    isDownloaded,
    error,
  };
};

export default useDownloadSong;
