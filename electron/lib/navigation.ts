/**
 * メインプロセス内のナビゲーション許可判定
 *
 * `will-navigate` ハンドラなどで、許可する遷移先かどうかを判定する純粋関数。
 * - ローカル開発/スタンドアロンサーバー (http://localhost:*)
 * - カスタムプロトコル (badwave://)
 * - 信頼済み OAuth プロバイダー (Supabase / Google) の https 遷移
 * のみを許可し、それ以外はブロックする。
 */

const TRUSTED_NAV_HOSTS = [
  "supabase.co",
  "supabase.in",
  "accounts.google.com",
];

export function isNavigationAllowed(navigationUrl: string): boolean {
  try {
    const url = new URL(navigationUrl);

    if (url.protocol === "badwave:") {
      return true;
    }

    // userinfo (@) によるホスト偽装を防止
    if (url.username || url.password) {
      return false;
    }

    // ローカル開発・Standaloneサーバーのみ http を許可
    if (
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    ) {
      return true;
    }

    // 外部 OAuth プロバイダーは https のみ許可
    if (url.protocol !== "https:") {
      return false;
    }

    return TRUSTED_NAV_HOSTS.some(
      (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
    );
  } catch {
    return false;
  }
}
