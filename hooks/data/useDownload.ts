import { useMemo } from "react";

/**
 * 音声・アセットのダウンロード用 URL を解決するカスタムフック
 *
 * http(s) URL を同期的に検証して返す（不要な React Query キャッシュ蓄積を防ぐ）
 *
 * @param {string} path - ダウンロードするファイルのパス
 * @returns {Object} ダウンロード状態と結果を含むオブジェクト
 * @property {string|undefined} fileUrl - 解決されたファイルURL
 * @property {boolean} isLoading - 読み込み中の状態（常に false）
 * @property {null} error - エラーオブジェクト（常に null）
 */
const useDownload = (path: string) => {
  const fileUrl = useMemo(() => {
    if (!path) {
      return undefined;
    }

    if (path.startsWith("http://") || path.startsWith("https://")) {
      return path;
    }

    return undefined;
  }, [path]);

  return { fileUrl, isLoading: false, error: null };
};

export default useDownload;
