import {
  keepPreviousData,
  onlineManager,
  useQuery,
} from "@tanstack/react-query";
import { CACHE_CONFIG } from "@/constants";
import { electronAPI, isNetworkError } from "@/libs/electron";

/**
 * getSectionData のセクション種別
 */
export type SectionDataType = "songs" | "spotlights" | "playlists";

export interface SectionQueryOptions<T> {
  queryKey: unknown[];
  /**
   * Web/Supabase 側の取得処理。
   * オフライン時は実行されず、スローした場合はネットワークエラー判定後に
   * offlineFallback を返す（それ以外のエラーはそのまま throw）。
   */
  webFn: () => Promise<T | null | undefined>;
  /** Electron 分岐（任意） */
  electron?: {
    /** getSectionData を使うセクション系キャッシュ */
    sectionKey?: string;
    sectionType?: SectionDataType;
    /** 任意のローカルDB取得。null/undefined なら Web 取得にフォールバック */
    getLocal?: () => Promise<T | null | undefined>;
  };
  initialData?: T;
  enabled?: boolean;
  /** ページ遷移時など古いデータを保持する */
  keepPreviousData?: boolean;
  /**
   * 取得結果を消費側の型に整える。
   * キャッシュ済みデータにも適用されるため、IDの正規化などに使う。
   */
  select?: (data: T | undefined) => T | undefined;
  /** Web オフライン時・ネットワークエラー時の戻り値（デフォルト undefined） */
  offlineFallback?: T;
  /**
   * Electron のセクションキャッシュが空で、Web 取得もできない場合の戻り値。
   * オンライン時は空キャッシュでも Web 取得を試みる。
   */
  emptySectionFallback?: T;
  staleTime?: number;
  gcTime?: number;
  retry?: boolean | number;
  networkMode?: "online" | "always" | "offlineFirst";
}

/**
 * 「Electronキャッシュ → Supabase」の二又データ取得を1箇所に集約するクエリヘルパー。
 * hooks/data の各フックは、queryKey と webFn だけを渡す薄いラッパーになる。
 *
 * - Electron: ローカルキャッシュを優先（セクション用 / 任意取得 の2パターン）
 * - Web: オフライン時はフェッチをスキップし、ネットワークエラーは静かに扱う
 */
export function useSectionQuery<T>(options: SectionQueryOptions<T>) {
  const {
    queryKey,
    webFn,
    electron,
    initialData,
    enabled = true,
    keepPreviousData: useKeepPreviousData = false,
    select,
    offlineFallback,
    emptySectionFallback,
    staleTime = CACHE_CONFIG.staleTime,
    gcTime = CACHE_CONFIG.gcTime,
    retry = false,
    networkMode,
  } = options;

  const queryFn = async (): Promise<T | undefined> => {
    if (electron && electronAPI.isElectron()) {
      const { sectionKey, sectionType, getLocal } = electron;
      try {
        if (getLocal) {
          const local = await getLocal();

          if (local != null) return local;

          // ローカルに見つからない場合は Web 取得にフォールバック
        } else if (sectionKey) {
          const cached = await electronAPI.cache.getSectionData<T>(
            sectionKey,
            sectionType ?? "songs",
          );

          // 空配列は「キャッシュ未同期」として Web 取得にフォールバックする。
          // IPC ハンドラは取得失敗時に reject するため、ここでの空配列は
          // 正常な「データなし」だけを意味する。
          if (hasData(cached)) return cached;
        }
      } catch (error) {
        // ローカルDBの読み取り失敗は、オンラインなら Web 取得で回復させる
        console.error("[useSectionQuery] local cache read failed:", error);
      }
    }

    // Web オフライン時はフェッチをスキップ（キャッシュがあればそれを表示）
    if (!onlineManager.isOnline()) {
      return offlineFallback ?? emptySectionFallback ?? undefined;
    }

    try {
      return (await webFn()) ?? undefined;
    } catch (error) {
      // ネットワークエラー・オフライン時はスローせずにフォールバック
      if (!onlineManager.isOnline() || isNetworkError(error)) {
        return offlineFallback ?? emptySectionFallback ?? undefined;
      }
      throw error;
    }
  };

  const effectiveNetworkMode = networkMode ?? (electron ? "always" : undefined);

  const query = useQuery({
    queryKey,
    queryFn,
    enabled,
    staleTime,
    gcTime,
    retry,
    ...(useKeepPreviousData ? { placeholderData: keepPreviousData } : {}),
    ...(initialData !== undefined ? { initialData } : {}),
    ...(select ? { select } : {}),
    ...(effectiveNetworkMode ? { networkMode: effectiveNetworkMode } : {}),
  });

  const isPaused = query.fetchStatus === "paused";

  return { ...query, isPaused };
}

/** 配列は要素がある場合のみ、それ以外は null/undefined 以外をデータありとみなす */
function hasData<T>(value: T | null | undefined): value is T {
  if (Array.isArray(value)) return value.length > 0;
  return value != null;
}