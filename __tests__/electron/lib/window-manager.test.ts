import { EventEmitter } from "events";

const createdWindows: MockBrowserWindow[] = [];
const mockLoadURL = jest.fn().mockResolvedValue(undefined);
const mockLoadFile = jest.fn().mockResolvedValue(undefined);

class MockBrowserWindow extends EventEmitter {
  options: Record<string, unknown>;
  visible = false;
  destroyed = false;
  show = jest.fn(() => {
    this.visible = true;
  });
  isVisible = jest.fn(() => this.visible);
  isDestroyed = jest.fn(() => this.destroyed);
  loadURL = mockLoadURL;
  loadFile = mockLoadFile;
  close = jest.fn(() => {
    this.destroyed = true;
    this.emit("closed");
  });
  focus = jest.fn();
  webContents = {
    openDevTools: jest.fn(),
    closeDevTools: jest.fn(),
    send: jest.fn(),
  };

  constructor(options: Record<string, unknown>) {
    super();
    this.options = options;
    createdWindows.push(this);
  }
}

jest.mock("electron", () => ({
  BrowserWindow: MockBrowserWindow,
  shell: {},
  app: {
    getAppPath: jest.fn(() => "/app"),
    getVersion: jest.fn(() => "2.3.4"),
    isPackaged: true,
  },
  screen: {
    getPrimaryDisplay: jest.fn(() => ({
      workAreaSize: { width: 1920, height: 1080 },
    })),
  },
}));

let mockIsDev = true;
jest.mock("@/electron/utils", () => ({
  get isDev() {
    return mockIsDev;
  },
  debugLog: jest.fn(),
}));

const mockStartNextServer = jest.fn().mockResolvedValue(13001);
const mockStopNextServer = jest.fn();
jest.mock("@/electron/lib/server", () => ({
  startNextServer: () => mockStartNextServer(),
  stopNextServer: () => mockStopNextServer(),
}));

const mockSetupThumbBar = jest.fn();
jest.mock("@/electron/lib/thumbbar", () => ({
  setupThumbBar: (...args: unknown[]) => mockSetupThumbBar(...args),
}));

import {
  SHOW_FALLBACK_TIMEOUT_MS,
  closeMiniPlayer,
  createMainWindow,
  createMiniPlayer,
} from "@/electron/lib/window-manager";

describe("electron/lib/window-manager", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    createdWindows.length = 0;
    mockIsDev = true;
  });

  afterEach(() => {
    for (const win of createdWindows) {
      if (!win.destroyed) {
        win.destroyed = true;
        win.emit("closed");
      }
    }
    closeMiniPlayer();
  });

  it("createMainWindow は show: false で生成し ready-to-show で show と setupThumbBar を 1 回だけ呼ぶ", async () => {
    const win = (await createMainWindow()) as unknown as MockBrowserWindow;

    expect(win.options.show).toBe(false);
    expect(win.show).not.toHaveBeenCalled();
    expect(mockSetupThumbBar).not.toHaveBeenCalled();

    win.emit("ready-to-show");

    expect(win.show).toHaveBeenCalledTimes(1);
    expect(mockSetupThumbBar).toHaveBeenCalledTimes(1);
    expect(mockSetupThumbBar).toHaveBeenCalledWith(win);

    // 2回目の発火では重複実行されない
    win.emit("ready-to-show");
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(mockSetupThumbBar).toHaveBeenCalledTimes(1);
  });

  it("ready-to-show が来ない場合でもフォールバックタイマーで show と setupThumbBar を呼ぶ", async () => {
    jest.useFakeTimers();
    try {
      const win = (await createMainWindow()) as unknown as MockBrowserWindow;

      expect(win.show).not.toHaveBeenCalled();
      expect(mockSetupThumbBar).not.toHaveBeenCalled();

      jest.advanceTimersByTime(SHOW_FALLBACK_TIMEOUT_MS);

      expect(win.show).toHaveBeenCalledTimes(1);
      expect(mockSetupThumbBar).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("loadURL 失敗時はエラーページを読み込んだ後に即時 show する", async () => {
    mockIsDev = false;
    mockStartNextServer.mockResolvedValueOnce(13001);
    mockLoadURL
      .mockRejectedValueOnce(new Error("connection refused"))
      .mockResolvedValueOnce(undefined);

    const win = (await createMainWindow()) as unknown as MockBrowserWindow;
    expect(mockLoadURL).toHaveBeenNthCalledWith(1, "http://localhost:13001");
    expect(mockLoadURL).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("data:text/html"),
    );
    expect(win.show).toHaveBeenCalledTimes(1);
  });

  it("sets sandbox: true in webPreferences, escapes error message HTML, and preserves <code> in dev error page", async () => {
    mockIsDev = false;
    mockStartNextServer.mockResolvedValueOnce(13001);
    mockLoadURL
      .mockRejectedValueOnce(new Error('<script>alert("xss")</script>'))
      .mockResolvedValueOnce(undefined);

    const win = (await createMainWindow()) as unknown as MockBrowserWindow;
    expect(
      (win.options.webPreferences as Record<string, unknown>).sandbox,
    ).toBe(true);
    const prodErrorUrl = mockLoadURL.mock.calls[1][0] as string;
    const prodHtml = decodeURIComponent(
      prodErrorUrl.replace("data:text/html;charset=utf-8,", ""),
    );
    expect(prodHtml).not.toContain("<script>");
    expect(prodHtml).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");

    mockLoadURL.mockReset();
    mockIsDev = true;
    mockLoadURL
      .mockRejectedValueOnce(new Error("dev server down"))
      .mockResolvedValueOnce(undefined);
    await createMainWindow();
    const devErrorUrl = mockLoadURL.mock.calls[1][0] as string;
    const devHtml = decodeURIComponent(
      devErrorUrl.replace("data:text/html;charset=utf-8,", ""),
    );
    expect(devHtml).toContain("<code>npm run dev</code>");
  });

  it("createMiniPlayer も show: false で生成し ready-to-show で show する", async () => {
    const miniWin = (await createMiniPlayer()) as unknown as MockBrowserWindow;

    expect(miniWin.options.show).toBe(false);
    expect(miniWin.show).not.toHaveBeenCalled();

    miniWin.emit("ready-to-show");

    expect(miniWin.show).toHaveBeenCalledTimes(1);
  });

  it("passes --app-version via additionalArguments for main and mini player windows", async () => {
    const mainWin = (await createMainWindow()) as unknown as MockBrowserWindow;
    const miniWin = (await createMiniPlayer()) as unknown as MockBrowserWindow;

    expect(
      (mainWin.options.webPreferences as Record<string, unknown>)
        .additionalArguments,
    ).toContain("--app-version=2.3.4");
    expect(
      (miniWin.options.webPreferences as Record<string, unknown>)
        .additionalArguments,
    ).toContain("--app-version=2.3.4");
  });
});
