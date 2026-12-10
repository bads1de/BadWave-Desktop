import { useCallback } from "react";
import { createClient } from "@/libs/supabase/client";
import { electronAPI } from "@/libs/electron/index";
import { useQueryClient } from "@tanstack/react-query";
import { CACHED_QUERIES, TABLES } from "@/constants";
import { useSyncBase } from "./useSyncBase";
import { assertSyncResult } from "./assertSyncResult";
import { getErrorMessage } from "@/libs/utils/error";

/**
 * スポットライト情報をバックグラウンドで同期する Syncer フック
 */
export const useSyncSpotlight = (options?: { autoSync?: boolean }) => {
  const { autoSync = true } = options ?? {};
  const queryClient = useQueryClient();

  const syncFn = useCallback(async () => {
    const supabase = createClient();
    const { data, error } = await supabase
      .from(TABLES.SPOTLIGHTS)
      .select("*")
      .order("created_at", { ascending: false });

    if (error) throw new Error(getErrorMessage(error));
    if (!data) return { success: true as const, count: 0 };

    // 1. メタデータを保存 (Videos)
    assertSyncResult(await electronAPI.cache.syncSpotlightsMetadata(data));

    // 2. セクション順序を保存
    const cacheKey = "home_spotlight";
    assertSyncResult(await electronAPI.cache.syncSection({ key: cacheKey, data }));

    // キャッシュ無効化
    await queryClient.invalidateQueries({
      queryKey: [CACHED_QUERIES.spotlight],
    });

    return { success: true as const, count: data.length };
  }, [queryClient]);

  return useSyncBase(syncFn, { autoSync });
};
