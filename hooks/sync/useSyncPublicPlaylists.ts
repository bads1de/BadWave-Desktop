import { useCallback } from "react";
import { createClient } from "@/libs/supabase/client";
import { electronAPI } from "@/libs/electron/index";
import { useQueryClient } from "@tanstack/react-query";
import { CACHED_QUERIES, TABLES } from "@/constants";
import { useSyncBase } from "./useSyncBase";
import { assertSyncResult } from "./assertSyncResult";
import { getErrorMessage } from "@/libs/utils/error";

/**
 * 公開プレイリスト（Public Playlists）をバックグラウンドで同期する Syncer フック
 */
export const useSyncPublicPlaylists = (
  limit: number = 6,
  options?: { autoSync?: boolean },
) => {
  const { autoSync = true } = options ?? {};
  const queryClient = useQueryClient();

  const syncFn = useCallback(async () => {
    const supabase = createClient();
    const { data, error } = await supabase
      .from(TABLES.PLAYLISTS)
      .select("*")
      .eq("is_public", true)
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error) throw new Error(getErrorMessage(error));
    if (!data) return { success: true as const, count: 0 };

    // 1. プレイリストメタデータを保存
    assertSyncResult(await electronAPI.cache.syncPlaylists(data));

    // 2. セクション順序を保存
    const cacheKey = "home_public_playlists";
    assertSyncResult(await electronAPI.cache.syncSection({ key: cacheKey, data }));

    // キャッシュ無効化
    await queryClient.invalidateQueries({
      queryKey: [CACHED_QUERIES.publicPlaylists, limit],
    });

    return { success: true as const, count: data.length };
  }, [limit, queryClient]);

  return useSyncBase(syncFn, { autoSync });
};
