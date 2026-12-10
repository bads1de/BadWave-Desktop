import { ipcMain } from "electron";

let mockIsPackaged = false;

// Mocks
jest.mock("electron", () => ({
  app: {
    get isPackaged() {
      return mockIsPackaged;
    },
  },
  ipcMain: {
    handle: jest.fn(),
  },
  session: {
    defaultSession: {
      enableNetworkEmulation: jest.fn(),
      webRequest: {
        onBeforeRequest: jest.fn(),
      },
    },
  },
}));

const mockSendToMainWindow = jest.fn();
jest.mock("@/electron/lib/window-manager", () => ({
  sendToMainWindow: (...args: any[]) => mockSendToMainWindow(...args),
}));

const mockStore = {
  get: jest.fn(),
  set: jest.fn(),
};

// モックのパス解決を確実にする
jest.mock("@/electron/lib/store", () => mockStore, { virtual: true });

jest.mock("@/electron/utils", () => ({
  debugLog: jest.fn(),
}));

describe("IPC: Settings", () => {
  let handlers: Record<string, Function> = {};

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsPackaged = false;
    handlers = {};
    (ipcMain.handle as jest.Mock).mockImplementation((channel, listener) => {
      handlers[channel] = listener;
    });
    
    jest.isolateModules(() => {
        const { setupSettingsHandlers, setIsSimulatingOffline } = require("@/electron/ipc/settings");
        setIsSimulatingOffline(false);
        setupSettingsHandlers();
    });
  });

  const invoke = async (channel: string, ...args: any[]) => {
    const handler = handlers[channel];
    if (!handler) {
      throw new Error(`No handler registered for ${channel}`);
    }
    return handler({}, ...args);
  };

  describe("Store operations", () => {
    it("gets store value for allowed key", async () => {
      mockStore.get.mockReturnValue(0.8);
      const result = await invoke("get-store-value", "player_volume");

      expect(mockStore.get).toHaveBeenCalledWith("player_volume");
      expect(result).toBe(0.8);
    });

    it("sets store value for allowed key", async () => {
      await invoke("set-store-value", "player_volume", 0.5);
      expect(mockStore.set).toHaveBeenCalledWith("player_volume", 0.5);
    });

    it("rejects internal keys such as music_library and cachedUser", async () => {
      await expect(
        invoke("get-store-value", "music_library"),
      ).rejects.toThrow();
      await expect(
        invoke("set-store-value", "music_library", { directoryPath: "C:\\" }),
      ).rejects.toThrow();
      await expect(
        invoke("set-store-value", "cachedUser", { id: "attacker" }),
      ).rejects.toThrow();
      expect(mockStore.set).not.toHaveBeenCalled();
    });
  });

  describe("Offline simulation", () => {
    it("toggles offline simulation", async () => {
      // Initial: false -> true
      let result = await invoke("toggle-offline-simulation");
      expect(result).toEqual({ isOffline: true });
      expect(require("electron").session.defaultSession.enableNetworkEmulation).toHaveBeenCalledWith({
        offline: true,
      });
      expect(require("electron").session.defaultSession.webRequest.onBeforeRequest).toHaveBeenCalledWith(
        { urls: ["*://*/*"] },
        expect.any(Function),
      );
      expect(mockSendToMainWindow).toHaveBeenCalledWith("offline-simulation-changed", true);

      // true -> false
      result = await invoke("toggle-offline-simulation");
      expect(result).toEqual({ isOffline: false });
      expect(require("electron").session.defaultSession.enableNetworkEmulation).toHaveBeenCalledWith({
        offline: false,
      });
      expect(require("electron").session.defaultSession.webRequest.onBeforeRequest).toHaveBeenCalledWith(
        { urls: ["*://*/*"] },
        null,
      );
      expect(mockSendToMainWindow).toHaveBeenCalledWith("offline-simulation-changed", false);
    });

    it("sets offline simulation explicitly", async () => {
      const result = await invoke("set-offline-simulation", true);
      expect(result).toEqual({ isOffline: true });
      expect(require("electron").session.defaultSession.enableNetworkEmulation).toHaveBeenCalledWith({
        offline: true,
      });
    });

    it("disables offline simulation mutations when app.isPackaged is true", async () => {
      mockIsPackaged = true;

      const toggleResult = await invoke("toggle-offline-simulation");
      const setResult = await invoke("set-offline-simulation", true);

      expect(toggleResult).toEqual({ isOffline: false });
      expect(setResult).toEqual({ isOffline: false });
      expect(
        require("electron").session.defaultSession.enableNetworkEmulation,
      ).not.toHaveBeenCalled();
    });
  });
});
