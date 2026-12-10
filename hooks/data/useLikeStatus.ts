import { createClient } from "@/libs/supabase/client";
import { useQuery, onlineManager } from "@tanstack/react-query";
import { CACHE_CONFIG, CACHED_QUERIES, TABLES } from "@/constants";
import { useNetworkStatus } from "@/hooks/utils/useNetworkStatus";
import {
  isElectron,
  cache as electronCache,
  isNetworkError,
} from "@/libs/electron";
import { isLocalSongId } from "@/libs/songUtils";

/** 曲のいいね状態を取得する (ローカルファースト) */
const useLikeStatus = (songId: string, userId?: string) => {
  const supabaseClient = createClient();
  const { isOnline } = useNetworkStatus();

  const {
    data: isLiked = false,
    isLoading,
    error,
  } = useQuery({
    queryKey: [CACHED_QUERIES.likeStatus, songId, userId],
    queryFn: async () => {
      if (!userId) {
        return false;
      }

      // --- Electron: ローカルDBから取得（ローカルファースト）---
      if (isElectron()) {
        const result = await electronCache.getLikeStatus({ userId, songId });
        return result.isLiked;
      }

      // --- Web: Supabaseから取得（フォールバック）---
      const { data, error } = await supabaseClient
        .from(TABLES.LIKED_SONGS_REGULAR)
        .select("*")
        .eq("user_id", userId)
        .eq("song_id", songId)
        .maybeSingle();

      if (error && error.code !== "PGRST116") {
        // オフラインまたはネットワークエラーの場合はfalseを返す
        if (!onlineManager.isOnline() || isNetworkError(error)) {
          return false; // キャッシュがあればそれを使用
        }
        console.error("Error fetching like status:", error);
        throw new Error("いいねの状態の取得に失敗しました");
      }

      return !!data;
    },
    staleTime: CACHE_CONFIG.staleTime,
    gcTime: CACHE_CONFIG.gcTime,
    networkMode: "always",
    // Electron環境またはオンライン時に有効
    enabled:
      (isElectron() || isOnline) &&
      !!userId &&
      !isLocalSongId(songId),
  });

  return {
    isLiked,
    isLoading,
    error,
  };
};

export default useLikeStatus;
