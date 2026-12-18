import type { Session } from "electron";

/**
 * R2 ストレージへのレスポンスのみを対象とする webRequest URL フィルタ
 * Next.js の localhost 静的アセット等にメインプロセス割り込みを発生させないために限定する
 */
export const R2_CORS_FILTER = {
  urls: [
    "https://*.r2.dev/*",
    "http://*.r2.dev/*",
    "https://r2.dev/*",
    "http://r2.dev/*",
  ],
};

/**
 * 指定された URL が Cloudflare R2 ストレージドメインか判定する
 */
export function isR2Url(url: string): boolean {
  try {
    const parsedUrl = new URL(url);
    return (
      parsedUrl.hostname.endsWith(".r2.dev") || parsedUrl.hostname === "r2.dev"
    );
  } catch {
    return false;
  }
}

/**
 * R2 ストレージリソースのレスポンスに CORS ヘッダを付与するハンドラを登録する
 */
export function setupR2CorsHeaders(
  targetSession: Pick<Session, "webRequest">,
): void {
  targetSession.webRequest.onHeadersReceived(
    R2_CORS_FILTER,
    (details, callback) => {
      const headers = { ...details.responseHeaders };

      if (isR2Url(details.url)) {
        // 既存のヘッダーがあっても強制的に書き換える（キャッシュによるポート不一致などを防ぐため）
        headers["Access-Control-Allow-Origin"] = ["*"];
        headers["Access-Control-Allow-Methods"] = ["GET, HEAD, OPTIONS"];
        headers["Access-Control-Allow-Headers"] = ["*"];
      }

      callback({ responseHeaders: headers });
    },
  );
}
