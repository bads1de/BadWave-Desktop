"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { useRouter } from "next/navigation";
import { createClient } from "@/libs/supabase/client";
import { uploadFileToR2, deleteFileFromR2 } from "@/actions/r2";
import { checkIsAdmin } from "@/actions/checkAdmin";
import { getErrorMessage } from "@/libs/utils/error";
import { sanitizeTitle } from "@/libs/utils";
import { serializeGenres } from "@/libs/songUtils";
import { electronAPI } from "@/libs/electron";
import { CACHED_QUERIES, TABLES } from "@/constants";
import { Song } from "@/types";
import { ERROR_MESSAGES } from "@/constants/errorMessages";

interface EditSongParams {
  id: string;
  title: string;
  author: string;
  lyrics?: string;
  genre: string[];
  videoFile?: File | null;
  songFile?: File | null;
  imageFile?: File | null;
  currentSong: Song;
}

interface EditModalHook {
  onClose: () => void;
}

/**
 * 曲の編集処理を行うカスタムフック
 *
 * @param editModal 編集モーダルのフック
 * @returns 編集ミューテーション
 */
const useEditSongMutation = (editModal: EditModalHook) => {
  const supabaseClient = createClient();
  const queryClient = useQueryClient();
  const router = useRouter();

  /**
   * ファイルのアップロード処理
   *
   * @param params アップロードパラメータ
   * @returns アップロードされたファイルのURL
   */
  const handleFileUpload = async ({
    file,
    bucketName,
    fileType,
    fileNamePrefix,
  }: {
    file: File;
    bucketName: "video" | "song" | "image";
    fileType: "video" | "audio" | "image";
    fileNamePrefix: string;
  }) => {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("bucketName", bucketName);
    formData.append("fileNamePrefix", fileNamePrefix);

    const result = await uploadFileToR2(formData);

    if (!result.success || !result.url) {
      throw new Error(
        result.error ||
          `${
            fileType === "video"
              ? "動画"
              : fileType === "audio"
                ? "曲"
                : "画像"
          }のアップロードに失敗しました`,
      );
    }

    return result.url;
  };

  return useMutation({
    mutationFn: async ({
      id,
      title,
      author,
      lyrics,
      genre,
      videoFile,
      songFile,
      imageFile,
      currentSong,
    }: EditSongParams) => {
      // 管理者権限チェック
      const { isAdmin } = await checkIsAdmin();

      if (!isAdmin) {
        throw new Error(ERROR_MESSAGES.ADMIN_REQUIRED);
      }

      if (!id) {
        throw new Error(ERROR_MESSAGES.SONG_ID_REQUIRED);
      }

      let updatedVideoPath = currentSong.video_path;
      let updatedSongPath = currentSong.song_path;
      let updatedImagePath = currentSong.image_path;

      const uploadedNewFiles: Array<{
        bucketName: "video" | "song" | "image";
        url: string;
      }> = [];
      const oldFilesToDelete: Array<{
        bucketName: "video" | "song" | "image";
        path: string;
      }> = [];

      const rollbackNewUploads = async () => {
        for (const item of uploadedNewFiles) {
          const key = item.url.split("/").pop();
          if (!key) continue;
          try {
            await deleteFileFromR2(item.bucketName, key);
          } catch (rollbackError) {
            console.error("Failed to rollback R2 upload:", rollbackError);
          }
        }
      };

      try {
        if (videoFile) {
          const videoPath = await handleFileUpload({
            file: videoFile,
            bucketName: "video",
            fileType: "video",
            fileNamePrefix: `video-${sanitizeTitle(title)}`,
          });
          uploadedNewFiles.push({ bucketName: "video", url: videoPath });
          if (currentSong.video_path) {
            oldFilesToDelete.push({
              bucketName: "video",
              path: currentSong.video_path,
            });
          }
          updatedVideoPath = videoPath;
        }

        if (songFile) {
          const songPath = await handleFileUpload({
            file: songFile,
            bucketName: "song",
            fileType: "audio",
            fileNamePrefix: `song-${sanitizeTitle(title)}`,
          });
          uploadedNewFiles.push({ bucketName: "song", url: songPath });
          if (currentSong.song_path) {
            oldFilesToDelete.push({
              bucketName: "song",
              path: currentSong.song_path,
            });
          }
          updatedSongPath = songPath;
        }

        if (imageFile) {
          const imagePath = await handleFileUpload({
            file: imageFile,
            bucketName: "image",
            fileType: "image",
            fileNamePrefix: `image-${sanitizeTitle(title)}`,
          });
          uploadedNewFiles.push({ bucketName: "image", url: imagePath });
          if (currentSong.image_path) {
            oldFilesToDelete.push({
              bucketName: "image",
              path: currentSong.image_path,
            });
          }
          updatedImagePath = imagePath;
        }

        // データベースを更新
        const { error } = await supabaseClient
          .from(TABLES.SONGS)
          .update({
            title,
            author,
            lyrics,
            genre: serializeGenres(genre),
            video_path: updatedVideoPath,
            song_path: updatedSongPath,
            image_path: updatedImagePath,
          })
          .eq("id", id);

        if (error) {
          throw new Error(getErrorMessage(error));
        }
      } catch (err) {
        await rollbackNewUploads();
        throw err;
      }

      // DB更新成功後に古いファイルを削除（非致命）
      for (const oldFile of oldFilesToDelete) {
        const key = oldFile.path.split("/").pop();
        if (!key) continue;
        try {
          const deleteResult = await deleteFileFromR2(oldFile.bucketName, key);
          if (!deleteResult.success) {
            console.error("ファイルの削除に失敗しました", deleteResult.error);
          }
        } catch (deleteError) {
          console.error("ファイルの削除に失敗しました", deleteError);
        }
      }

      // Electron環境: ローカルDB (キャッシュ) を即座に更新
      if (electronAPI.isElectron()) {
        try {
          await electronAPI.cache.syncSongsMetadata([
            {
              ...currentSong,
              id,
              title,
              author,
              lyrics,
              genre: serializeGenres(genre),
              video_path: updatedVideoPath,
              song_path: updatedSongPath,
              image_path: updatedImagePath,
              created_at: currentSong.created_at,
            },
          ]);
        } catch (e) {
          console.error("Local cache update failed:", e);
        }
      }

      return { id, title };
    },
    onSuccess: ({ id }) => {
      // 関連するキャッシュを無効化
      queryClient.invalidateQueries({
        queryKey: [CACHED_QUERIES.songById, id],
      });
      queryClient.invalidateQueries({ queryKey: [CACHED_QUERIES.trendSongs] });
      queryClient.invalidateQueries({
        queryKey: [CACHED_QUERIES.songsByGenres],
      });

      // UIを更新
      router.refresh();
      toast.success("曲を編集しました");

      // モーダルを閉じる
      editModal.onClose();
    },
    onError: (error: Error) => {
      console.error("Edit song error:", error);
      toast.error(getErrorMessage(error, ERROR_MESSAGES.EDIT_FAILED));
    },
  });
};

export default useEditSongMutation;
