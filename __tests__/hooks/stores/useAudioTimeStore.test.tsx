/**
 * @jest-environment jsdom
 */
import { act } from "@testing-library/react";
import useAudioTimeStore from "@/hooks/stores/useAudioTimeStore";

describe("useAudioTimeStore", () => {
  beforeEach(() => {
    act(() => {
      useAudioTimeStore.getState().reset();
    });
  });

  it("初期値が 0 である", () => {
    expect(useAudioTimeStore.getState().currentTime).toBe(0);
  });

  it("setCurrentTime で時刻を更新でき、reset で 0 に戻る", () => {
    act(() => {
      useAudioTimeStore.getState().setCurrentTime(42.5);
    });
    expect(useAudioTimeStore.getState().currentTime).toBe(42.5);

    act(() => {
      useAudioTimeStore.getState().reset();
    });
    expect(useAudioTimeStore.getState().currentTime).toBe(0);
  });

  it("同じ時刻を連続セットした場合は購読リスナーを再通知しない", () => {
    const listener = jest.fn();
    const unsubscribe = useAudioTimeStore.subscribe(listener);

    act(() => {
      useAudioTimeStore.getState().setCurrentTime(15);
      useAudioTimeStore.getState().setCurrentTime(15);
    });

    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
