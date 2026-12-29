/**
 * @jest-environment jsdom
 */
import { renderHook, act } from "@testing-library/react";
import { createPersistedStore } from "@/hooks/utils/createPersistedStore";

let capturedPersistOptions: Record<string, unknown> | undefined;

// Mock zustand persist middleware
jest.mock("zustand/middleware", () => ({
  persist: (config: any, options: any) => (set: any, get: any, api: any) => {
    capturedPersistOptions = options;
    const baseState = config(set, get, api);
    return {
      ...baseState,
      _persist: { rehydrate: jest.fn(), onFinishHydration: jest.fn() },
    };
  },
}));

describe("createPersistedStore", () => {
  beforeEach(() => {
    capturedPersistOptions = undefined;
  });
  it("should create a store with initial state and hasHydrated", () => {
    const useTestStore = createPersistedStore<{
      value: string;
      setValue: (v: string) => void;
    }>(
      (set) => ({
        value: "initial",
        setValue: (v: string) => set({ value: v } as any),
      }),
      "test-store"
    );

    const { result } = renderHook(() => useTestStore());
    expect(result.current.value).toBe("initial");
    expect(result.current.hasHydrated).toBeDefined();
  });

  it("should update state when setter is called", () => {
    const useTestStore = createPersistedStore<{
      count: number;
      increment: () => void;
    }>(
      (set) => ({
        count: 0,
        increment: () => set({ count: 1 } as any),
      }),
      "test-counter"
    );

    const { result } = renderHook(() => useTestStore());

    act(() => {
      result.current.increment();
    });

    expect(result.current.count).toBe(1);
  });

  it("should set hasHydrated to true after rehydration", () => {
    const useTestStore = createPersistedStore(
      (set) => ({
        x: 1,
      }),
      "test-hydrate"
    );

    const { result } = renderHook(() => useTestStore());

    act(() => {
      result.current.setHasHydrated(true);
    });

    expect(result.current.hasHydrated).toBe(true);
  });

  it("forwards partialize, version, migrate, and skipHydration options to persist", () => {
    const partialize = (state: { count: number; temp: string; hasHydrated: boolean }) => ({
      count: state.count,
    });
    const migrate = jest.fn((persisted: unknown) => persisted as { count: number });

    const useTestStore = createPersistedStore<
      { count: number; temp: string },
      { count: number }
    >(
      () => ({ count: 0, temp: "ephemeral" }),
      "test-options",
      {
        version: 2,
        partialize,
        migrate,
        skipHydration: true,
      },
    );

    renderHook(() => useTestStore());

    expect(capturedPersistOptions?.name).toBe("test-options");
    expect(capturedPersistOptions?.version).toBe(2);
    expect(capturedPersistOptions?.partialize).toBe(partialize);
    expect(capturedPersistOptions?.migrate).toBe(migrate);
    expect(capturedPersistOptions?.skipHydration).toBe(true);
  });

  it("forwards preState, rehydratedState, and error through onRehydrateStorage and sets hasHydrated", () => {
    const afterRehydrate = jest.fn();
    const onRehydrateStorage = jest.fn(() => afterRehydrate);
    const setHasHydrated = jest.fn();

    const useTestStore = createPersistedStore<{ count: number }>(
      () => ({ count: 1 }),
      "test-on-rehydrate",
      { onRehydrateStorage },
    );

    renderHook(() => useTestStore());

    const wrapper = capturedPersistOptions?.onRehydrateStorage as (
      state: unknown,
    ) => (rehydratedState?: unknown, error?: unknown) => void;
    const preState = { count: 1, hasHydrated: false, setHasHydrated };
    const rehydratedState = { count: 5, hasHydrated: false, setHasHydrated };
    const sampleError = new Error("hydrate failed");

    const finish = wrapper(preState);
    expect(onRehydrateStorage).toHaveBeenCalledWith(preState);

    finish(rehydratedState, sampleError);
    expect(afterRehydrate).toHaveBeenCalledWith(rehydratedState, sampleError);
    expect(setHasHydrated).toHaveBeenCalledWith(true);
  });

  it("does not throw when custom onRehydrateStorage returns void", () => {
    const onRehydrateStorage = jest.fn();
    const setHasHydrated = jest.fn();

    const useTestStore = createPersistedStore<{ count: number }>(
      () => ({ count: 1 }),
      "test-on-rehydrate-void",
      { onRehydrateStorage },
    );

    renderHook(() => useTestStore());

    const wrapper = capturedPersistOptions?.onRehydrateStorage as (
      state: unknown,
    ) => (rehydratedState?: unknown, error?: unknown) => void;
    const rehydratedState = { count: 2, hasHydrated: false, setHasHydrated };

    expect(() => wrapper(rehydratedState)(rehydratedState)).not.toThrow();
    expect(setHasHydrated).toHaveBeenCalledWith(true);
  });
});
