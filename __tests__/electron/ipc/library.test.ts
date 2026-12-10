import { ipcMain } from "electron";
import * as fs from "fs";
import * as path from "path";
import * as mm from "music-metadata";

// Mocks
jest.mock("electron", () => ({
  ipcMain: {
    handle: jest.fn(),
  },
  app: {
    getPath: jest.fn().mockReturnValue("/tmp/userData"),
  },
}));

const mockStore = {
  get: jest.fn(),
  set: jest.fn(),
};
jest.mock("@/electron/lib/store", () => mockStore);

jest.mock("fs", () => ({
  promises: {
    readdir: jest.fn(),
    stat: jest.fn(),
    access: jest.fn(),
    realpath: jest.fn((p: string) => Promise.resolve(p)),
  },
}));

jest.mock("path", () => {
  const actual = jest.requireActual("path");
  return {
    join: (...args: string[]) => args.join("/"),
    resolve: (p: string) => actual.posix.resolve(p),
    normalize: (p: string) => actual.posix.normalize(p),
    relative: (from: string, to: string) => actual.posix.relative(from, to),
    isAbsolute: (p: string) => actual.posix.isAbsolute(p),
    extname: (file: string) => {
      const parts = file.split(".");
      return parts.length > 1 ? "." + parts[parts.length - 1] : "";
    },
    basename: (file: string) => file.split("/").pop() || file,
  };
});

jest.mock("music-metadata", () => ({
  parseFile: jest.fn(),
}));

jest.mock("@/electron/utils", () => ({
  debugLog: jest.fn(),
}));

jest.mock("@/electron/lib/window-manager", () => ({
  getMainWindow: jest.fn().mockReturnValue({
    isDestroyed: () => false,
    webContents: {
      send: jest.fn(),
    },
  }),
  sendToMainWindow: jest.fn(),
}));

describe("IPC: Library", () => {
  let handlers: Record<string, Function> = {};
  let allowDirectory!: (directoryPath: string) => void;

  beforeEach(() => {
    jest.clearAllMocks();
    handlers = {};
    (ipcMain.handle as jest.Mock).mockImplementation((channel, listener) => {
      handlers[channel] = listener;
    });
    
    jest.isolateModules(() => {
        ({ allowDirectory } = require("@/electron/lib/allowed-directories"));
        const { setupLibraryHandlers } = require("@/electron/ipc/library");
        setupLibraryHandlers();
    });
  });

  const invoke = async (channel: string, ...args: any[]) => {
    const handler = handlers[channel];
    if (!handler) {
      throw new Error(`No handler registered for ${channel}`);
    }
    return handler({}, ...args);
  };

  describe("handle-scan-mp3-files", () => {
    it("scans directory for mp3 files", async () => {
      const mockDir = "/music";
      const mockFiles = [
        { name: "song1.mp3", isDirectory: () => false, isFile: () => true },
        { name: "image.jpg", isDirectory: () => false, isFile: () => true },
        { name: "subdir", isDirectory: () => true, isFile: () => false },
      ];
      const mockSubFiles = [
        { name: "song2.mp3", isDirectory: () => false, isFile: () => true },
      ];

      (fs.promises.readdir as jest.Mock).mockImplementation(async (dir) => {
        if (dir === mockDir) return mockFiles;
        if (dir === mockDir + "/subdir") return mockSubFiles;
        return [];
      });

      (fs.promises.stat as jest.Mock).mockResolvedValue({ mtimeMs: 1000 });
      mockStore.get.mockReturnValue(null); // No saved library
      allowDirectory(mockDir);

      const result = await invoke("handle-scan-mp3-files", mockDir);

      expect(result.files).toHaveLength(2);
      expect(result.files).toContain("/music/song1.mp3");
      expect(result.files).toContain("/music/subdir/song2.mp3");
      
      expect(mockStore.set).toHaveBeenCalled();
    });
  });

  describe("symlink loop protection", () => {
    it("should not infinite loop on circular directory references", async () => {
      const dirA = "/music/dirA";
      const dirB = "/music/dirA/dirB";

      // dirA contains dirB, dirB contains dirA (circular)
      (fs.promises.readdir as jest.Mock).mockImplementation(async (dir) => {
        if (dir === dirA) {
          return [
            { name: "song.mp3", isDirectory: () => false, isFile: () => true },
            { name: "dirB", isDirectory: () => true, isFile: () => false },
          ];
        }
        if (dir === dirB) {
          return [
            { name: "dirA", isDirectory: () => true, isFile: () => false },
          ];
        }
        return [];
      });

      (fs.promises.stat as jest.Mock).mockResolvedValue({ mtimeMs: 1000 });
      mockStore.get.mockReturnValue(null);
      allowDirectory(dirA);

      const result = await invoke("handle-scan-mp3-files", dirA);

      // Should find 1 file without infinite loop
      expect(result.files).toHaveLength(1);
      expect(result.files).toContain("/music/dirA/song.mp3");
    });
  });

  describe("directory allowlist", () => {
    it("rejects directories that were not selected by the user", async () => {
      const result = await invoke("handle-scan-mp3-files", "/not-approved");

      expect(result.error).toBe("Directory is not allowed");
      expect(fs.promises.readdir).not.toHaveBeenCalled();
    });

    it("allows the saved music library directory", async () => {
      mockStore.get.mockReturnValue({
        directoryPath: "/saved-music",
        files: {},
      });
      (fs.promises.readdir as jest.Mock).mockResolvedValue([]);

      const result = await invoke("handle-scan-mp3-files", "/saved-music");

      expect(result.error).toBeUndefined();
      expect(fs.promises.readdir).toHaveBeenCalled();
    });
  });

  describe("handle-get-mp3-metadata", () => {
    it("parses metadata from file", async () => {
      const filePath = "/music/song1.mp3";
      const mockMetadata = { common: { title: "Test Song" } };
      allowDirectory("/music");

      (fs.promises.stat as jest.Mock).mockResolvedValue({ mtimeMs: 1000 });
      mockStore.get.mockReturnValue(null);
      (mm.parseFile as jest.Mock).mockResolvedValue(mockMetadata);

      const result = await invoke("handle-get-mp3-metadata", filePath);

      expect(result.metadata).toEqual(mockMetadata);
      expect(result.fromCache).toBe(false);
      expect(mm.parseFile).toHaveBeenCalledWith(filePath);
    });

    it("returns cached metadata if file not modified", async () => {
      const filePath = "/music/song1.mp3";
      const mockMetadata = { common: { title: "Test Song" } };

      (fs.promises.stat as jest.Mock).mockResolvedValue({ mtimeMs: 1000 });
      mockStore.get.mockReturnValue({
        directoryPath: "/music",
        files: {
          [filePath]: {
            metadata: mockMetadata,
            lastModified: 1000,
          },
        },
      });

      const result = await invoke("handle-get-mp3-metadata", filePath);

      expect(result.metadata).toEqual(mockMetadata);
      expect(result.fromCache).toBe(true);
      expect(mm.parseFile).not.toHaveBeenCalled();
    });

    it("rejects paths outside allowed music directories", async () => {
      mockStore.get.mockReturnValue({
        directoryPath: "/music",
        files: {},
      });

      const result = await invoke("handle-get-mp3-metadata", "/other/secret.mp3");

      expect(result.error).toBeDefined();
      expect(mm.parseFile).not.toHaveBeenCalled();
    });

    it("rejects paths containing .. segments", async () => {
      allowDirectory("/music");

      const result = await invoke(
        "handle-get-mp3-metadata",
        "/music/../etc/passwd",
      );

      expect(result.error).toBeDefined();
      expect(mm.parseFile).not.toHaveBeenCalled();
    });
  });
});
