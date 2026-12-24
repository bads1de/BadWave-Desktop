import { useCallback } from "react";
import { useUser } from "@/hooks/auth/useUser";
import { createClient } from "@/libs/supabase/client";
import { electronAPI } from "@/libs/electron/index";
import { useQueryClient } from "@tanstack/react-query";
import { CACHED_QUERIES } from "@/constants";
import { Song, SongWithRecommendation } from "@/types";
import { mapRecommendationToSong } from "@/libs/songUtils";
import { useSyncBase } from "./useSyncBase";
import { assertSyncResult } from "./assertSyncResult";
import { getErrorMessage } from "@/libs/utils/error";

/**
 * おすすめ曲（Recommendations）をバックグラウンドで同期する Syncer フック
 */
export const useSyncRecommendations = (
  limit: number = 10,
  options?: { autoSync?: boolean },
) => {
  const { autoSync = true } = options ?? {};
  const { user } = useUser();
  const userId = user?.id;
  const queryClient = useQueryClient();

  const syncFn = useCallback(async () => {
    const supabase = createClient();
    const { data, error } = await supabase.rpc("get_recommendations", {
      p_user_id: userId!,
      p_limit: limit,
    });

    if (error) throw new Error(getErrorMessage(error));
    if (!data) return { success: true as const, count: 0 };

    const songs: Song[] = data.map((item: SongWithRecommendation) =>
      mapRecommendationToSong(item, userId!),
    );

    // 1. メタデータを保存
    assertSyncResult(await electronAPI.cache.syncSongsMetadata(songs));

    // 2. セクション順序を保存（ワイヤ上は id のみ参照されるため Song から射影する）
    const cacheKey = `home_recommendations_${userId!}`;
    assertSyncResult(
      await electronAPI.cache.syncSection({
        key: cacheKey,
        data: songs.map((song) => ({ id: song.id, title: song.title })),
      }),
    );

    // キャッシュ無効化
    await queryClient.invalidateQueries({
      queryKey: [CACHED_QUERIES.recommendations, userId!, limit],
    });

    return { success: true as const, count: songs.length };
  }, [userId, limit, queryClient]);

  return useSyncBase(syncFn, {
    autoSync,
    canSync: () => !!userId,
  });
};
