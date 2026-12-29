import type { ElectronAPI } from "@/electron/electron-env";

const mockExposeInMainWorld = jest.fn();
const mockInvoke = jest.fn();

jest.mock("electron", () => ({
  contextBridge: {
    exposeInMainWorld: (...args: unknown[]) => mockExposeInMainWorld(...args),
  },
  ipcRenderer: {
    invoke: (...args: unknown[]) => mockInvoke(...args),
    on: jest.fn(),
    send: jest.fn(),
    removeListener: jest.fn(),
  },
}));

function loadExposedApi(): ElectronAPI {
  mockExposeInMainWorld.mockClear();
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/electron/preload/index");
  });
  expect(mockExposeInMainWorld).toHaveBeenCalledWith(
    "electron",
    expect.any(Object),
  );
  return mockExposeInMainWorld.mock.calls[0][1] as ElectronAPI;
}

describe("preload IPC API contract", () => {
  it("appInfo.getVersion prefers --app-version arg over npm_package_version", () => {
    const originalArgv = process.argv;
    const originalEnvVersion = process.env.npm_package_version;

    try {
      process.argv = [...originalArgv, "--app-version=2.3.4"];
      delete process.env.npm_package_version;

      const api = loadExposedApi();
      expect(api.appInfo.getVersion()).toBe("2.3.4");
    } finally {
      process.argv = originalArgv;
      if (originalEnvVersion === undefined) {
        delete process.env.npm_package_version;
      } else {
        process.env.npm_package_version = originalEnvVersion;
      }
    }
  });

  it("store.set forwards arrays and objects to ipcRenderer.invoke", async () => {
    mockInvoke.mockResolvedValue(true);
    const api = loadExposedApi();
    const payload = { items: [1, 2, 3], nested: { ok: true } };

    await api.store.set("BADWAVE_QUERY_CACHE", payload);

    expect(mockInvoke).toHaveBeenCalledWith(
      "set-store-value",
      "BADWAVE_QUERY_CACHE",
      payload,
    );
  });

  it("ElectronAPI type includes cache.debugDumpDb and Discord setActivity result contract", async () => {
    mockInvoke.mockResolvedValue({ success: true });
    const api = loadExposedApi();

    const dumpFn: ElectronAPI["cache"]["debugDumpDb"] = api.cache.debugDumpDb;
    expect(typeof dumpFn).toBe("function");

    const discordResult: Awaited<
      ReturnType<ElectronAPI["discord"]["setActivity"]>
    > = await api.discord.setActivity({ details: "Listening" });
    expect(discordResult.success).toBe(true);
  });
});
