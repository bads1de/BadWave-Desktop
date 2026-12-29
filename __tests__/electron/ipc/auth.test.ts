import { ipcMain } from "electron";

interface MockAuthWindowInstance {
  destroyed: boolean;
  focus: jest.Mock;
  show: jest.Mock;
  loadURL: jest.Mock;
  close: jest.Mock;
  isDestroyed: jest.Mock;
  webContents: NodeJS.EventEmitter;
}

const createdWindows: MockAuthWindowInstance[] = [];

jest.mock("electron", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { EventEmitter } = require("events");
  class MockAuthWindow extends EventEmitter {
    destroyed = false;
    focus = jest.fn();
    show = jest.fn();
    loadURL = jest.fn();
    close = jest.fn(() => {
      this.destroyed = true;
      this.emit("closed");
    });
    isDestroyed = jest.fn(() => this.destroyed);
    webContents = new EventEmitter();

    constructor() {
      super();
      createdWindows.push(this as unknown as MockAuthWindowInstance);
    }
  }

  return {
    ipcMain: { handle: jest.fn() },
    app: {
      getPath: jest.fn().mockReturnValue("/tmp/userData"),
      isPackaged: false,
    },
    shell: { openExternal: jest.fn() },
    BrowserWindow: MockAuthWindow,
  };
});

const mockStoreInstance = {
  set: jest.fn(),
  get: jest.fn(),
  delete: jest.fn(),
};

jest.mock("electron-store", () => {
  return jest.fn().mockImplementation(() => mockStoreInstance);
});

const mockMainWindow = { isDestroyed: () => false };
const mockSendToMainWindow = jest.fn();
jest.mock("@/electron/lib/window-manager", () => ({
  getMainWindow: jest.fn(() => mockMainWindow),
  sendToMainWindow: (...args: unknown[]) => mockSendToMainWindow(...args),
  SECURE_WEB_PREFERENCES: {
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
  },
}));

describe("IPC: Auth", () => {
  let handlers: Record<string, (...args: unknown[]) => Promise<unknown>> = {};

  beforeEach(() => {
    jest.clearAllMocks();
    createdWindows.length = 0;
    handlers = {};
    (ipcMain.handle as jest.Mock).mockImplementation((channel, listener) => {
      handlers[channel] = listener;
    });

    // モジュールを再読み込みして、新しいStoreインスタンス（モック）を作成させる
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { setupAuthHandlers } = require("@/electron/ipc/auth");
      setupAuthHandlers();
    });
  });

  const invoke = async (channel: string, ...args: unknown[]) => {
    const handler = handlers[channel];
    if (!handler) {
      throw new Error(`No handler registered for ${channel}`);
    }
    return handler({}, ...args);
  };

  it("registers handlers", () => {
    expect(handlers["save-cached-user"]).toBeDefined();
    expect(handlers["get-cached-user"]).toBeDefined();
    expect(handlers["clear-cached-user"]).toBeDefined();
    expect(handlers["auth:open-oauth-window"]).toBeDefined();
  });

  describe("save-cached-user", () => {
    it("saves user to store", async () => {
      const user = { id: "123", email: "test@example.com" };
      const result = await invoke("save-cached-user", user);

      expect(mockStoreInstance.set).toHaveBeenCalledWith("cachedUser", user);
      expect(result).toEqual({ success: true });
    });

    it("handles errors", async () => {
      mockStoreInstance.set.mockImplementation(() => {
        throw new Error("Store error");
      });

      const result = await invoke("save-cached-user", { id: "1" });
      expect(result).toEqual({ success: false, error: "Store error" });
    });
  });

  describe("get-cached-user", () => {
    it("retrieves user from store", async () => {
      const user = { id: "123" };
      mockStoreInstance.get.mockReturnValue(user);

      const result = await invoke("get-cached-user");
      expect(mockStoreInstance.get).toHaveBeenCalledWith("cachedUser", null);
      expect(result).toEqual(user);
    });
  });

  describe("clear-cached-user", () => {
    it("deletes user from store", async () => {
      const result = await invoke("clear-cached-user");
      expect(mockStoreInstance.delete).toHaveBeenCalledWith("cachedUser");
      expect(result).toEqual({ success: true });
    });
  });

  describe("auth:open-oauth-window", () => {
    it("prevents multiple OAuth windows and only closes on exact /auth/callback pathname", async () => {
      const authUrl = "https://project.supabase.co/auth/v1/authorize";

      await invoke("auth:open-oauth-window", authUrl);
      await invoke("auth:open-oauth-window", authUrl);

      expect(createdWindows).toHaveLength(1);
      expect(createdWindows[0].focus).toHaveBeenCalledTimes(1);

      const win = createdWindows[0];
      win.webContents.emit(
        "will-navigate",
        {},
        "https://evil.example/prefix/auth/callback/extra",
      );
      expect(win.close).not.toHaveBeenCalled();

      win.webContents.emit(
        "will-navigate",
        {},
        "http://localhost:4321/auth/callback?code=abc",
      );
      expect(win.close).toHaveBeenCalledTimes(1);
      expect(mockSendToMainWindow).toHaveBeenCalledWith("auth-window-closed");
    });
  });
});
