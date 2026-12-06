import { ipcMain, BrowserWindow } from "electron";
import { CHANNELS } from "@/electron/channels";

const mockCreateMiniPlayer = jest.fn().mockResolvedValue(undefined);
const mockCloseMiniPlayer = jest.fn();
const mockGetMiniPlayerWindow = jest.fn();
const mockSendToMainWindow = jest.fn().mockReturnValue(true);

const mockCallerWindowClose = jest.fn();

jest.mock("electron", () => ({
  ipcMain: {
    handle: jest.fn(),
  },
  BrowserWindow: {
    fromWebContents: jest.fn(() => ({
      isDestroyed: () => false,
      close: mockCallerWindowClose,
    })),
  },
}));

jest.mock("@/electron/lib/window-manager", () => ({
  getMiniPlayerWindow: () => mockGetMiniPlayerWindow(),
  createMiniPlayer: () => mockCreateMiniPlayer(),
  closeMiniPlayer: () => mockCloseMiniPlayer(),
  sendToMainWindow: (...args: unknown[]) => mockSendToMainWindow(...args),
}));

describe("electron/ipc/mini-player", () => {
  let handlers: Record<string, Function> = {};

  beforeEach(() => {
    jest.clearAllMocks();
    handlers = {};
    (ipcMain.handle as jest.Mock).mockImplementation(
      (channel: string, listener: Function) => {
        handlers[channel] = listener;
      },
    );

    jest.isolateModules(() => {
      const { setupMiniPlayerHandlers } = require("@/electron/ipc/mini-player");
      setupMiniPlayerHandlers();
    });
  });

  const invoke = async (channel: string, ...args: unknown[]) => {
    const handler = handlers[channel];
    if (!handler) throw new Error(`No handler registered for ${channel}`);
    return handler({ sender: {} }, ...args);
  };

  it("mini-player:close は呼び出し元ウィンドウを閉じず closeMiniPlayer のみ呼ぶ", async () => {
    const result = await invoke(CHANNELS.MINI_PLAYER_CLOSE);

    expect(result).toEqual({ success: true });
    expect(mockCallerWindowClose).not.toHaveBeenCalled();
    expect(mockCloseMiniPlayer).toHaveBeenCalledTimes(1);
    expect(BrowserWindow.fromWebContents).not.toHaveBeenCalled();
  });

  it("mini-player:open は新規作成時に MINI_PLAYER_REQUEST_STATE を重複送信しない", async () => {
    mockGetMiniPlayerWindow.mockReturnValue(null);

    const result = await invoke(CHANNELS.MINI_PLAYER_OPEN);

    expect(result).toEqual({ success: true });
    expect(mockCreateMiniPlayer).toHaveBeenCalledTimes(1);
    expect(mockSendToMainWindow).not.toHaveBeenCalledWith(
      CHANNELS.MINI_PLAYER_REQUEST_STATE,
    );
  });

  it("mini-player:open は既存ウィンドウ再利用時に MINI_PLAYER_REQUEST_STATE を送信する", async () => {
    mockGetMiniPlayerWindow.mockReturnValue({
      isDestroyed: () => false,
    });

    const result = await invoke(CHANNELS.MINI_PLAYER_OPEN);

    expect(result).toEqual({ success: true });
    expect(mockCreateMiniPlayer).toHaveBeenCalledTimes(1);
    expect(mockSendToMainWindow).toHaveBeenCalledWith(
      CHANNELS.MINI_PLAYER_REQUEST_STATE,
    );
  });
});
