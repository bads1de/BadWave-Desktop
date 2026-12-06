/**
 * @jest-environment jsdom
 */
import { onlineManager, focusManager, QueryClient } from "@tanstack/react-query";
import {
  setupOnlineManager,
  setupFocusManager,
  setupMutationResume,
} from "@/libs/queryOnlineManager";

// electron API のモック (setup.ts で設定されているが、ここでも明示)
if (typeof window !== "undefined" && !window.electron) {
  (window as any).electron = {
    appInfo: { isElectron: true },
    dev: { getOfflineSimulationStatus: jest.fn().mockResolvedValue({ isOffline: false }) },
    ipc: { on: jest.fn().mockReturnValue(() => {}) }
  };
}

describe("libs/queryOnlineManager", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("setupOnlineManager", () => {
    it("onlineManager のイベントリスナーを設定すること", () => {
      const spy = jest.spyOn(onlineManager, "setEventListener");
      setupOnlineManager();
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
    });
  });

  describe("setupFocusManager", () => {
    it("Electron環境の場合、focusManager のイベントリスナーを設定すること", () => {
      if (window.electron) {
        window.electron.appInfo.isElectron = true;
      }

      const spy = jest.spyOn(focusManager, "setEventListener");
      setupFocusManager();
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
    });

    it("Web環境の場合、何も設定しないこと", () => {
      if (window.electron) {
        window.electron.appInfo.isElectron = false;
      }

      const spy = jest.spyOn(focusManager, "setEventListener");
      setupFocusManager();
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });
  });

  describe("setupMutationResume", () => {
    it("paused mutation が 0 件ならオンライン復帰時に resumePausedMutations も invalidateQueries も呼ばれないこと", () => {
      onlineManager.setOnline(false);
      const queryClient = new QueryClient();
      const resumeSpy = jest
        .spyOn(queryClient, "resumePausedMutations")
        .mockResolvedValue(undefined);
      const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");

      const unsubscribe = setupMutationResume(queryClient);
      onlineManager.setOnline(true);

      expect(resumeSpy).not.toHaveBeenCalled();
      expect(invalidateSpy).not.toHaveBeenCalled();
      unsubscribe();
    });

    it("paused mutation が存在する場合のみ resumePausedMutations を呼び、無差別 invalidateQueries は行わないこと", async () => {
      onlineManager.setOnline(false);
      const queryClient = new QueryClient();
      jest.spyOn(queryClient.getMutationCache(), "getAll").mockReturnValue([
        { state: { isPaused: true } } as any,
      ]);
      const resumeSpy = jest
        .spyOn(queryClient, "resumePausedMutations")
        .mockResolvedValue(undefined);
      const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");

      const unsubscribe = setupMutationResume(queryClient);
      onlineManager.setOnline(true);

      expect(resumeSpy).toHaveBeenCalledTimes(1);
      await Promise.resolve();
      expect(invalidateSpy).not.toHaveBeenCalled();
      unsubscribe();
    });
  });
});