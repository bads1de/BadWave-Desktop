/**
 * IPC 同期戻り値の共通チェックヘルパー。
 * Electron の同期ハンドラは例外を throw せず `{ success: false, error }` を返すため、
 * 失敗をサイレントに握り潰さず useSyncBase の catch へ伝播させる。
 */
export function assertSyncResult(
  result: { success?: boolean; error?: string } | null | undefined,
): void {
  if (result && result.success === false) {
    throw new Error(result.error ?? "Sync failed");
  }
}
