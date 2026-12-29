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
  let flushPendingLibrarySaves!: () => void;

  beforeEach(() => {
    jest.clearAllMocks();
    handlers = {};
    (ipcMain.handle as jest.Mock).mockImplementation((channel, listener) => {
      handlers[channel] = listener;
    });
    
    jest.isolateModules(() => {
        ({ allowDirectory } = require("@/electron/lib/allowed-directories"));
        const libraryModule = require("@/electron/ipc/library");
        flushPendingLibrarySaves = libraryModule.flushPendingLibrarySaves;
        libraryModule.setupLibraryHandlers();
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
    it("parses metadata with skipCovers: true and strips picture/native", async () => {
      jest.useFakeTimers();
      try {
        const filePath = "/music/song1.mp3";
        const rawMetadata = {
          common: {
            title: "Test Song",
            artist: "Test Artist",
            album: "Test Album",
            genre: ["Pop"],
            picture: [{ format: "image/jpeg", data: new Uint8Array([1, 2, 3]) }],
          },
          format: { duration: 200, bitrate: 320000 },
          native: { ID3v2: [{ id: "APIC", value: {} }] },
        };
        const expectedSanitized = {
          common: {
            title: "Test Song",
            artist: "Test Artist",
            album: "Test Album",
            genre: ["Pop"],
          },
          format: { duration: 200 },
        };

        allowDirectory("/music");

        (fs.promises.stat as jest.Mock).mockResolvedValue({ mtimeMs: 1000 });
        mockStore.get.mockReturnValue({
          directoryPath: "/music",
          files: {
            [filePath]: { lastModified: 1000 },
          },
        });
        (mm.parseFile as jest.Mock).mockResolvedValue(rawMetadata);

        const result = await invoke("handle-get-mp3-metadata", filePath);

        expect(result.metadata).toEqual(expectedSanitized);
        expect(result.fromCache).toBe(false);
        expect(mm.parseFile).toHaveBeenCalledWith(filePath, { skipCovers: true });

        jest.advanceTimersByTime(1000);

        expect(mockStore.set).toHaveBeenCalledWith(
          "music_library",
          expect.objectContaining({
            files: expect.objectContaining({
              [filePath]: expect.objectContaining({
                metadata: expectedSanitized,
                lastModified: 1000,
              }),
            }),
          }),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it("returns sanitized cached metadata if file not modified", async () => {
      const filePath = "/music/song1.mp3";
      const cachedRawMetadata = {
        common: {
          title: "Test Song",
          picture: [{ format: "image/jpeg", data: new Uint8Array([1, 2]) }],
        },
        format: { duration: 150, bitrate: 128000 },
        native: { ID3v2: [] },
      };

      (fs.promises.stat as jest.Mock).mockResolvedValue({ mtimeMs: 1000 });
      mockStore.get.mockReturnValue({
        directoryPath: "/music",
        files: {
          [filePath]: {
            metadata: cachedRawMetadata,
            lastModified: 1000,
          },
        },
      });

      const result = await invoke("handle-get-mp3-metadata", filePath);

      expect(result.metadata).toEqual({
        common: { title: "Test Song" },
        format: { duration: 150 },
      });
      expect(result.fromCache).toBe(true);
      expect(mm.parseFile).not.toHaveBeenCalled();
    });

    it("returns sanitized metadata from handle-get-cached-files-with-metadata", async () => {
      const filePath = "/music/song1.mp3";
      mockStore.get.mockImplementation((key: string) => {
        if (key === "music_library") {
          return {
            directoryPath: "/music",
            files: {
              [filePath]: {
                lastModified: 1000,
                metadata: {
                  common: {
                    title: "Cached Song",
                    picture: [{ format: "image/png", data: new Uint8Array([5]) }],
                  },
                  native: { ID3v2: [] },
                },
              },
            },
          };
        }
        return undefined;
      });

      const result = await invoke("handle-get-cached-files-with-metadata");

      expect(result.exists).toBe(true);
      expect(result.files).toEqual([
        {
          path: filePath,
          lastModified: 1000,
          metadata: {
            common: { title: "Cached Song" },
          },
        },
      ]);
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

    it("flushes pending metadata updates immediately via flushPendingLibrarySaves without mutating cached object", async () => {
      jest.useFakeTimers();
      try {
        const filePath = "/music/song1.mp3";
        const originalLibrary = {
          directoryPath: "/music",
          files: {
            [filePath]: { lastModified: 1000 },
          },
        };
        allowDirectory("/music");
        (fs.promises.stat as jest.Mock).mockResolvedValue({ mtimeMs: 1000 });
        mockStore.get.mockReturnValue(originalLibrary);
        (mm.parseFile as jest.Mock).mockResolvedValue({
          common: { title: "Flushed Song" },
          format: { duration: 120 },
        });

        await invoke("handle-get-mp3-metadata", filePath);
        expect(mockStore.set).not.toHaveBeenCalled();

        flushPendingLibrarySaves();

        expect(mockStore.set).toHaveBeenCalledTimes(1);
        expect(mockStore.set).toHaveBeenCalledWith(
          "music_library",
          expect.objectContaining({
            files: expect.objectContaining({
              [filePath]: expect.objectContaining({
                metadata: {
                  common: { title: "Flushed Song" },
                  format: { duration: 120 },
                },
                lastModified: 1000,
              }),
            }),
          }),
        );
        expect(originalLibrary.files[filePath]).toEqual({ lastModified: 1000 });

        // flush 済みのため、タイマー経過後も再保存されない
        jest.advanceTimersByTime(1000);
        expect(mockStore.set).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it("drops stale pending updates for removed or switched-directory files when scan saves library", async () => {
      jest.useFakeTimers();
      try {
        const oldFile = "/music/song1.mp3";
        const newFile = "/other-music/song2.mp3";
        allowDirectory("/music");
        allowDirectory("/other-music");
        (fs.promises.stat as jest.Mock).mockResolvedValue({ mtimeMs: 1000 });
        mockStore.get.mockReturnValue({
          directoryPath: "/music",
          files: {
            [oldFile]: { lastModified: 1000 },
          },
        });
        (mm.parseFile as jest.Mock).mockResolvedValue({
          common: { title: "Old Song" },
        });

        await invoke("handle-get-mp3-metadata", oldFile);

        (fs.promises.readdir as jest.Mock).mockResolvedValue([
          { name: "song2.mp3", isDirectory: () => false, isFile: () => true },
        ]);
        await invoke("handle-scan-mp3-files", "/other-music");

        const getMusicLibraryCalls = () =>
          mockStore.set.mock.calls.filter(([key]) => key === "music_library");

        expect(getMusicLibraryCalls()).toHaveLength(1);
        expect(mockStore.set).toHaveBeenCalledWith("music_library", {
          directoryPath: "/other-music",
          files: {
            [newFile]: { lastModified: 1000 },
          },
        });

        // 古いディレクトリの保留更新が後追いで上書きしないこと
        jest.advanceTimersByTime(1000);
        expect(getMusicLibraryCalls()).toHaveLength(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it("merges matching pending metadata into scan result and avoids lost updates", async () => {
      jest.useFakeTimers();
      try {
        const filePath = "/music/song1.mp3";
        allowDirectory("/music");
        (fs.promises.stat as jest.Mock).mockResolvedValue({ mtimeMs: 1000 });
        mockStore.get.mockReturnValue({
          directoryPath: "/music",
          files: {
            [filePath]: { lastModified: 1000 },
          },
        });
        (mm.parseFile as jest.Mock).mockResolvedValue({
          common: { title: "Fresh Metadata" },
        });

        await invoke("handle-get-mp3-metadata", filePath);

        (fs.promises.readdir as jest.Mock).mockResolvedValue([
          { name: "song1.mp3", isDirectory: () => false, isFile: () => true },
        ]);
        await invoke("handle-scan-mp3-files", "/music");

        expect(mockStore.set).toHaveBeenCalledWith("music_library", {
          directoryPath: "/music",
          files: {
            [filePath]: {
              lastModified: 1000,
              metadata: { common: { title: "Fresh Metadata" } },
            },
          },
        });

        const librarySaveCountAfterScan = mockStore.set.mock.calls.filter(
          ([key]) => key === "music_library",
        ).length;
        expect(librarySaveCountAfterScan).toBe(1);

        jest.advanceTimersByTime(1000);
        expect(
          mockStore.set.mock.calls.filter(([key]) => key === "music_library"),
        ).toHaveLength(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it("discards pending update for the same file and avoids mutating cached object on metadata error", async () => {
      jest.useFakeTimers();
      try {
        const filePath = "/music/song1.mp3";
        const originalLibrary = {
          directoryPath: "/music",
          files: {
            [filePath]: { lastModified: 1000 },
          },
        };
        allowDirectory("/music");
        mockStore.get.mockReturnValue(originalLibrary);

        // 1 回目は成功して保留キューへ
        (fs.promises.stat as jest.Mock).mockResolvedValueOnce({ mtimeMs: 1000 });
        (mm.parseFile as jest.Mock).mockResolvedValueOnce({
          common: { title: "Before Error" },
        });
        await invoke("handle-get-mp3-metadata", filePath);

        // 2 回目は失敗
        (fs.promises.stat as jest.Mock).mockResolvedValueOnce({ mtimeMs: 2000 });
        (mm.parseFile as jest.Mock).mockRejectedValueOnce(new Error("Corrupt MP3"));
        const result = await invoke("handle-get-mp3-metadata", filePath);

        expect(result.error).toBe("Corrupt MP3");
        expect(originalLibrary.files[filePath]).toEqual({ lastModified: 1000 });
        expect(mockStore.set).toHaveBeenCalledWith("music_library", {
          directoryPath: "/music",
          files: {
            [filePath]: {
              lastModified: 1000,
              error: "Corrupt MP3",
            },
          },
        });

        // 古い成功保留がエラーを上書きしないこと
        mockStore.set.mockClear();
        jest.advanceTimersByTime(1000);
        expect(mockStore.set).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
