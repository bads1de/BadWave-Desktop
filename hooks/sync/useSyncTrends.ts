import { useCallback } from "react";
import { createClient } from "@/libs/supabase/client";
import { electronAPI } from "@/libs/electron/index";
import { useQueryClient } from "@tanstack/react-query";
import { CACHED_QUERIES, TABLES } from "@/constants";
import { subMonths, subWeeks, subDays } from "date-fns";
import { useSyncBase } from "./useSyncBase";
import { assertSyncResult } from "./assertSyncResult";
import { getErrorMessage } from "@/libs/utils/error";

/**
 * トレンド情報をバックグラウンドで同期する Syncer フック
 */
export const useSyncTrends = (
  period: "all" | "month" | "week" | "day" = "all",
  options?: { autoSync?: boolean },
) => {
  const { autoSync = true } = options ?? {};
  const queryClient = useQueryClient();

  const syncFn = useCallback(async () => {
    const supabase = createClient();
    let query = supabase.from(TABLES.SONGS).select("*");

    switch (period) {
      case "month":
        query = query.gte("created_at", subMonths(new Date(), 1).toISOString());
        break;
      case "week":
        query = query.gte("created_at", subWeeks(new Date(), 1).toISOString());
        break;
      case "day":
        query = query.gte("created_at", subDays(new Date(), 1).toISOString());
        break;
    }

    const { data, error } = await query
      .order("count", { ascending: false })
      .limit(10);

    if (error) throw new Error(getErrorMessage(error));
    if (!data) return { success: true as const, count: 0 };

    // 1. メタデータを保存
    assertSyncResult(await electronAPI.cache.syncSongsMetadata(data));

    // 2. セクション順序を保存
    const cacheKey = `trend_${period}`;
    assertSyncResult(await electronAPI.cache.syncSection({ key: cacheKey, data }));

    // キャッシュ無効化
    await queryClient.invalidateQueries({
      queryKey: [CACHED_QUERIES.trendSongs, period],
    });

    return { success: true as const, count: data.length };
  }, [period, queryClient]);

  return useSyncBase(syncFn, { autoSync });
};
