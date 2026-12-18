import { create } from "zustand";
import { persist } from "zustand/middleware";
import { Song } from "@/types";
import { isLocalSongId } from "@/libs/songUtils";

// Map <-> 配列 の変換ヘルパー（JSON永続化用）
type LocalSongEntry = [string, Song];

/** localStorage に永続化するローカル曲メタデータの最大件数 */
export const MAX_PERSISTED_LOCAL_SONGS = 100;

interface PlayerStore {
  ids: string[];
  activeId?: string;
  isRepeating: boolean;
  isShuffling: boolean;
  shuffledIds: string[];
  isLoading: boolean;
  hasHydrated: boolean;
  localSongs: Map<string, Song>;
  setId: (id: string) => void;
  setIds: (ids: string[]) => void;
  setLocalSong: (song: Song) => void;
  setLocalSongs: (songs: Song[]) => void;
  getLocalSong: (id: string) => Song | undefined;
  /** 曲データ、アクティブID、IDリストを同時に設定（オフライン再生用） */
  playSongWithData: (song: Song, ids: string[]) => void;
  toggleRepeat: () => void;
  toggleShuffle: () => void;
  reset: () => void;
  getNextSongId: () => string | undefined;
  getPreviousSongId: () => string | undefined;
  setIsLoading: (isLoading: boolean) => void;
  setHasHydrated: (state: boolean) => void;
  play: () => void;
}

/**
 * 再生リストを direction 方向に1つ進めた曲IDを返す。
 * リピート/シャッフルの挙動は従来の getNextSongId / getPreviousSongId と同一。
 *
 * @param state - プレイヤーの再生状態
 * @param direction - 1: 次へ / -1: 前へ
 * @returns 移動先の曲ID (移動できない場合は undefined)
 */
function stepSong(
  state: Pick<
    PlayerStore,
    "ids" | "activeId" | "isShuffling" | "isRepeating" | "shuffledIds"
  >,
  direction: 1 | -1,
): string | undefined {
  const { ids, activeId, isShuffling, isRepeating, shuffledIds } = state;

  if (ids.length === 0) {
    return undefined;
  }

  // リピート時は現在の曲に留まる
  if (isRepeating) {
    return activeId;
  }

  const list = isShuffling ? shuffledIds : ids;
  const currentIndex = list.findIndex((id) => id === activeId);
  if (currentIndex === -1) return undefined;

  const nextIndex = (currentIndex + direction + list.length) % list.length;
  return list[nextIndex];
}

function shuffleIds(ids: string[]): string[] {
  const result = [...ids];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * localStorage へ永続化する localSongs エントリを選別する。
 * - オンライン曲は SQLite / Supabase から取得できるため除外する
 * - 再起動時の再生状態復元に必要な「再生中 (activeId) および現在キュー (ids) 内のローカル曲」のみ保持する
 * - サイズ肥大化を防ぐため lyrics を除外し、件数上限でキャップする
 */
export function selectPersistedLocalSongs(
  state: Pick<PlayerStore, "activeId" | "ids" | "localSongs">,
  maxEntries: number = MAX_PERSISTED_LOCAL_SONGS,
): LocalSongEntry[] {
  if (maxEntries <= 0 || state.localSongs.size === 0) {
    return [];
  }

  const entries: LocalSongEntry[] = [];
  const seen = new Set<string>();

  const tryAdd = (rawId: string | undefined) => {
    if (!rawId || entries.length >= maxEntries) return;
    const id = String(rawId);
    if (seen.has(id) || !isLocalSongId(id)) return;
    const song = state.localSongs.get(id);
    if (!song) return;
    seen.add(id);
    const lightSong: Song = { ...song };
    delete (lightSong as Partial<Song>).lyrics;
    entries.push([id, lightSong]);
  };

  tryAdd(state.activeId);
  for (const id of state.ids) {
    if (entries.length >= maxEntries) break;
    tryAdd(id);
  }

  return entries;
}

/**
 * プレイヤーの状態を管理するカスタムフック
 *
 * @returns {Object} プレイヤーの状態と操作関数
 * @property {string[]} ids - 再生リストの曲ID
 * @property {string|undefined} activeId - 現在再生中の曲ID
 * @property {boolean} isRepeating - リピート再生中かどうか
 * @property {boolean} isShuffling - シャッフル再生中かどうか
 * @property {string[]} shuffledIds - シャッフルされた曲IDリスト
 * @property {boolean} isLoading - ローディング中かどうか
 * @property {function} setId - 現在の曲IDを設定する関数
 * @property {function} setIds - 再生リストを設定する関数
 * @property {function} toggleRepeat - リピート切り替え関数
 * @property {function} toggleShuffle - シャッフル切り替え関数
 * @property {function} reset - プレイヤーをリセットする関数
 * @property {function} getNextSongId - 次の曲IDを取得する関数
 * @property {function} getPreviousSongId - 前の曲IDを取得する関数
 * @property {function} setIsLoading - ローディング状態を設定する関数
 * @property {function} play - 再生を開始する関数
 */
const usePlayer = create<PlayerStore>()(
  persist(
    (set, get) => ({
      ids: [],
      activeId: undefined,
      isRepeating: false,
      isShuffling: false,
      shuffledIds: [],
      isLoading: false,
      hasHydrated: false,
      localSongs: new Map<string, Song>(),
      // Supabase のIDは数値で返るため、どの経路から来ても文字列に揃える
      setId: (id: string) => set({ activeId: String(id) }),
      setIds: (ids: string[]) =>
        set((state) => {
          const normalized = ids.map(String);
          return {
            ids: normalized,
            ...(state.isShuffling
              ? { shuffledIds: shuffleIds(normalized) }
              : {}),
          };
        }),
      setLocalSong: (song: Song) =>
        set((state) => {
          const newLocalSongs = new Map(state.localSongs);
          const normalized = { ...song, id: String(song.id) };
          newLocalSongs.set(normalized.id, normalized);
          return { localSongs: newLocalSongs };
        }),
      setLocalSongs: (songs: Song[]) =>
        set((state) => {
          const newLocalSongs = new Map(state.localSongs);
          for (const song of songs) {
            const normalized = { ...song, id: String(song.id) };
            newLocalSongs.set(normalized.id, normalized);
          }
          return { localSongs: newLocalSongs };
        }),
      getLocalSong: (id: string) => {
        const state = get();
        return state.localSongs.get(String(id));
      },
      playSongWithData: (song: Song, ids: string[]) =>
        set((state) => {
          const normalized = { ...song, id: String(song.id) };
          const newLocalSongs = new Map(state.localSongs);
          newLocalSongs.set(normalized.id, normalized);
          const normalizedIds = ids.map(String);
          return {
            localSongs: newLocalSongs,
            activeId: normalized.id,
            ids: normalizedIds,
            ...(state.isShuffling
              ? { shuffledIds: shuffleIds(normalizedIds) }
              : {}),
          };
        }),
      toggleRepeat: () => set((state) => ({ isRepeating: !state.isRepeating })),
      toggleShuffle: () =>
        set((state) => {
          const newShuffledIds = !state.isShuffling
            ? shuffleIds(state.ids)
            : [...state.ids];
          return {
            isShuffling: !state.isShuffling,
            shuffledIds: newShuffledIds,
          };
        }),
      reset: () =>
        set({
          ids: [],
          activeId: undefined,
          isRepeating: false,
          isShuffling: false,
          shuffledIds: [],
          isLoading: false,
        }),
      getNextSongId: () => stepSong(get(), 1),
      getPreviousSongId: () => stepSong(get(), -1),
      setIsLoading: (isLoading: boolean) => set({ isLoading }),
      setHasHydrated: (state: boolean) => set({ hasHydrated: state }),
      play: () => set({ isLoading: true }),
    }),
    {
      name: "badwave-player",
      // isLoading, hasHydrated は永続化から除外
      partialize: (state) => ({
        ids: state.ids,
        activeId: state.activeId,
        isRepeating: state.isRepeating,
        isShuffling: state.isShuffling,
        shuffledIds: state.shuffledIds,
        // 再起動時復元に最低限必要なキュー内ローカル曲のみ永続化
        localSongs: selectPersistedLocalSongs(state),
      }),
      // 復元時に配列をMapに変換
      merge: (persistedState, currentState) => {
        const persisted = persistedState as Partial<PlayerStore> & { localSongs?: LocalSongEntry[] };
        return {
          ...currentState,
          ...(persisted as unknown as Partial<PlayerStore>),
          localSongs: persisted?.localSongs
            ? new Map<string, Song>(persisted.localSongs as LocalSongEntry[])
            : currentState.localSongs,
        };
      },
      onRehydrateStorage: () => (state) => {
        state?.setHasHydrated(true);
      },
    }
  )
);

export default usePlayer;
