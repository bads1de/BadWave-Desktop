import { useCallback } from "react";
import { useUser } from "@/hooks/auth/useUser";
import { createClient } from "@/libs/supabase/client";
import { electronAPI } from "@/libs/electron/index";
import { useQueryClient } from "@tanstack/react-query";
import { CACHED_QUERIES, TABLES } from "@/constants";
import { extractSongsFromJoin } from "@/libs/songUtils";
import { useSyncBase } from "./useSyncBase";
import { assertSyncResult } from "./assertSyncResult";
import { getErrorMessage } from "@/libs/utils/error";

/**
 * Liked Songs をバックグラウンドで同期する Syncer フック
 *
 * このフックは、オンライン時に Supabase から最新の Liked Songs を取得し、
 * ローカル DB に同期（Upsert）します。同期完了後、React Query のキャッシュを
 * 無効化して UI を更新します。
 *
 * @param options.autoSync - true の場合、マウント時およびオンライン復帰時に自動同期
 * @returns sync - 手動で同期をトリガーする関数
 * @returns isSyncing - 現在同期中かどうか
 */
export const useSyncLikedSongs = (options?: { autoSync?: boolean }) => {
  const { autoSync = true } = options ?? {};
  const { user } = useUser();
  const userId = user?.id;
  const queryClient = useQueryClient();

  const syncFn = useCallback(async () => {
    const supabase = createClient();
    const { data, error } = await supabase
      .from(TABLES.LIKED_SONGS_REGULAR)
      .select("*, songs(*)")
      .eq("user_id", userId!)
      .order("created_at", { ascending: false });

    if (error) throw new Error(getErrorMessage(error));

    if (!data) return { success: true as const, count: 0 };

    const songs = extractSongsFromJoin(data);

    assertSyncResult(await electronAPI.cache.syncLikedSongs({ userId: userId!, songs }));

    // キャッシュを無効化してUIを更新
    await queryClient.invalidateQueries({
      queryKey: [CACHED_QUERIES.likedSongs],
    });

    return { success: true as const, count: songs.length };
  }, [userId, queryClient]);

  return useSyncBase(syncFn, {
    autoSync,
    canSync: () => !!userId,
  });
};
