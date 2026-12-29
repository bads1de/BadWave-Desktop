import { create, StoreApi, UseBoundStore } from "zustand";
import { persist, PersistOptions } from "zustand/middleware";

type PersistHydrated = {
  hasHydrated: boolean;
  setHasHydrated: (state: boolean) => void;
};

export type CreatePersistedStoreOptions<
  S extends object,
  PersistedState = S & PersistHydrated,
> = Omit<PersistOptions<S & PersistHydrated, PersistedState>, "name">;

/**
 * hasHydrated 管理を自動化する persisted ストアファクトリー
 *
 * persist ミドルウェアを使用するストアで毎回同じ hasHydrated / setHasHydrated /
 * onRehydrateStorage のボイラープレートを書く必要がなくなる。
 *
 * @example
 * const useVolumeStore = createPersistedStore(
 *   (set) => ({
 *     volume: 0.5,
 *     setVolume: (v: number) => set({ volume: Math.max(0, Math.min(1, v)) }),
 *   }),
 *   "badwave-volume",
 * );
 */
export function createPersistedStore<
  S extends object,
  PersistedState = S & PersistHydrated,
>(
  initializer: (
    set: StoreApi<S & PersistHydrated>["setState"],
    get: () => S & PersistHydrated,
  ) => S,
  name: string,
  options?: CreatePersistedStoreOptions<S, PersistedState>,
): UseBoundStore<StoreApi<S & PersistHydrated>> {
  const { onRehydrateStorage, ...restOptions } = options ?? {};

  return create<S & PersistHydrated>()(
    persist(
      (set, get) => ({
        ...initializer(set, get as () => S & PersistHydrated),
        hasHydrated: false,
        setHasHydrated: (state: boolean) =>
          set({ hasHydrated: state } as unknown as Partial<S & PersistHydrated>),
      }),
      {
        ...restOptions,
        name,
        onRehydrateStorage: (preState) => {
          const customCb = onRehydrateStorage?.(preState);
          return (rehydratedState, error) => {
            customCb?.(rehydratedState, error);
            rehydratedState?.setHasHydrated(true);
          };
        },
      },
    ),
  );
}
