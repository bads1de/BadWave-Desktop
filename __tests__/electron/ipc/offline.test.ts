import { ipcMain, app } from "electron";
import * as fs from "fs";
import * as http from "http";
import * as https from "https";
import * as path from "path";
import { downloadToFile } from "@/electron/lib/download";
import { generateLocalSongId } from "@/electron/lib/song-id";

const mockUpdateWhere = jest.fn().mockResolvedValue(undefined);
const mockUpdateSet = jest.fn(() => ({
  where: mockUpdateWhere,
}));

const mockDb = {
  query: {
    songs: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
  },
  insert: jest.fn(() => ({
    values: jest.fn(() => ({
      onConflictDoUpdate: jest.fn().mockResolvedValue(undefined),
    })),
  })),
  update: jest.fn(() => ({
    set: mockUpdateSet,
  })),
  delete: jest.fn(() => ({
    where: jest.fn().mockResolvedValue(undefined),
  })),
};

jest.mock("electron", () => ({
  ipcMain: {
    handle: jest.fn(),
  },
  app: {
    getPath: jest.fn().mockReturnValue("/tmp/badwave"),
  },
}));

jest.mock("fs", () => {
  const actual = jest.requireActual("fs");
  return {
    ...actual,
    promises: {
      mkdir: jest.fn().mockResolvedValue(undefined),
      unlink: jest.fn().mockResolvedValue(undefined),
      stat: jest.fn(),
    },
    existsSync: jest.fn(),
    createWriteStream: jest.fn(),
    unlink: jest.fn(),
  };
});

jest.mock("@/electron/db/client", () => ({
  getDb: jest.fn(() => mockDb),
}));

jest.mock("@/electron/lib/error", () => ({
  getErrorMessage: jest.fn((e) => (e instanceof Error ? e.message : "error")),
}));

jest.mock("@/electron/utils", () => ({
  toLocalPath: jest.fn((p: string) => p.replace("badwave://file/", "")),
}));

jest.mock("@/electron/lib/download", () => ({
  downloadToFile: jest.fn().mockResolvedValue(undefined),
}));

describe("electron/ipc/offline", () => {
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
      const { setupOfflineDownloadHandlers } = require("@/electron/ipc/offline");
      setupOfflineDownloadHandlers();
    });
  });

  const invoke = async (channel: string, ...args: any[]) => {
    const handler = handlers[channel];
    if (!handler) throw new Error(`No handler registered for ${channel}`);
    return handler({}, ...args);
  };

  describe("check-offline-status", () => {
    it("should return isDownloaded=true when record exists", async () => {
      mockDb.query.songs.findFirst.mockResolvedValue({
        songPath: "badwave://file/song.mp3",
        imagePath: "badwave://file/image.jpg",
        videoPath: null,
      });

      const result = await invoke("check-offline-status", "song-1");

      expect(result).toEqual({
        isDownloaded: true,
        localPath: "badwave://file/song.mp3",
        localImagePath: "badwave://file/image.jpg",
        localVideoPath: undefined,
      });
    });

    it("should return isDownloaded=false when no record", async () => {
      mockDb.query.songs.findFirst.mockResolvedValue(null);

      const result = await invoke("check-offline-status", "song-1");

      expect(result).toEqual({ isDownloaded: false });
    });

    it("should return isDownloaded=false on error", async () => {
      mockDb.query.songs.findFirst.mockRejectedValue(new Error("DB error"));

      const result = await invoke("check-offline-status", "song-1");

      expect(result).toEqual({ isDownloaded: false });
    });

    it("local_ ID に非メディア拡張子が含まれる場合は stat せず false を返す", async () => {
      const invalidId = generateLocalSongId("C:/Windows/win.ini");
      const result = await invoke("check-offline-status", invalidId);

      expect(fs.promises.stat).not.toHaveBeenCalled();
      expect(result).toEqual({ isDownloaded: false });
    });

    it("local_ ID にパストラバーサルが含まれる場合は stat せず false を返す", async () => {
      const traversalId = generateLocalSongId("C:/music/../secret.mp3");
      const result = await invoke("check-offline-status", traversalId);

      expect(fs.promises.stat).not.toHaveBeenCalled();
      expect(result).toEqual({ isDownloaded: false });
    });
  });

  describe("get-offline-songs", () => {
    it("should return mapped offline songs", async () => {
      const dbSongs = [
        {
          id: "song-1",
          userId: "user-1",
          title: "Test Song",
          author: "Artist",
          songPath: "badwave://file/song.mp3",
          imagePath: "badwave://file/image.jpg",
          originalSongPath: "https://example.com/song.mp3",
          originalImagePath: "https://example.com/image.jpg",
          originalVideoPath: null,
          videoPath: null,
          duration: 180,
          genre: "pop",
          lyrics: "test lyrics",
          createdAt: "2024-01-01",
          downloadedAt: new Date("2024-06-01"),
        },
      ];
      mockDb.query.songs.findMany.mockResolvedValue(dbSongs);

      const result = await invoke("get-offline-songs");

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        id: "song-1",
        title: "Test Song",
        is_downloaded: true,
        song_path: "badwave://file/song.mp3",
      });
    });

    it("should return empty array on error", async () => {
      mockDb.query.songs.findMany.mockRejectedValue(new Error("DB error"));

      const result = await invoke("get-offline-songs");

      expect(result).toEqual([]);
    });
  });

  describe("download-song", () => {
    it("falls back to safe extensions when remote URLs have disallowed extensions", async () => {
      const result = await invoke("download-song", {
        id: "song-1",
        userId: "user-1",
        title: "Test Song",
        author: "Artist",
        song_path: "https://example.com/payload.exe",
        image_path: "https://example.com/xss.svg",
        created_at: new Date().toISOString(),
      });

      expect(result.success).toBe(true);
      const calls = (downloadToFile as jest.Mock).mock.calls;
      const expectedSongPath = path.join(
        "/tmp/badwave",
        "offline_storage",
        "songs",
        "song-1.mp3",
      );
      const expectedImagePath = path.join(
        "/tmp/badwave",
        "offline_storage",
        "images",
        "song-1.jpg",
      );
      expect(calls).toContainEqual([
        "https://example.com/payload.exe",
        expectedSongPath,
      ]);
      expect(calls).toContainEqual([
        "https://example.com/xss.svg",
        expectedImagePath,
      ]);
    });
  });

  describe("delete-offline-song", () => {
    it("should clear local paths via update without deleting song record", async () => {
      const songPath = path.join(
        "/tmp/badwave",
        "offline_storage",
        "songs",
        "song.mp3",
      );
      const imagePath = path.join(
        "/tmp/badwave",
        "offline_storage",
        "images",
        "image.jpg",
      );
      mockDb.query.songs.findFirst.mockResolvedValue({
        id: "song-1",
        songPath: `badwave://file/${songPath}`,
        imagePath: `badwave://file/${imagePath}`,
        videoPath: null,
      });

      const result = await invoke("delete-offline-song", "song-1");

      expect(result).toEqual({ success: true });
      expect(fs.existsSync).not.toHaveBeenCalled();
      expect(fs.promises.unlink).toHaveBeenCalledTimes(2);
      expect(fs.promises.unlink).toHaveBeenCalledWith(songPath);
      expect(fs.promises.unlink).toHaveBeenCalledWith(imagePath);
      expect(mockDb.delete).not.toHaveBeenCalled();
      expect(mockDb.update).toHaveBeenCalledTimes(1);
      expect(mockUpdateSet).toHaveBeenCalledWith({
        songPath: null,
        imagePath: null,
        videoPath: null,
        downloadedAt: null,
      });
    });

    it("should skip unlink for paths outside offline_storage or with disallowed extensions", async () => {
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
      const traversalPath = path.join(
        "/tmp/badwave",
        "offline_storage",
        "..",
        "secret.mp3",
      );
      const disallowedExtPath = path.join(
        "/tmp/badwave",
        "offline_storage",
        "songs",
        "evil.exe",
      );
      mockDb.query.songs.findFirst.mockResolvedValue({
        id: "song-1",
        songPath: `badwave://file/${traversalPath}`,
        imagePath: "badwave://file/C:/Windows/win.ini",
        videoPath: `badwave://file/${disallowedExtPath}`,
      });

      const result = await invoke("delete-offline-song", "song-1");

      expect(result).toEqual({ success: true });
      expect(fs.promises.unlink).not.toHaveBeenCalled();
      expect(mockDb.update).toHaveBeenCalledTimes(1);
      warnSpy.mockRestore();
    });

    it("should return error when song not found", async () => {
      mockDb.query.songs.findFirst.mockResolvedValue(null);

      const result = await invoke("delete-offline-song", "song-1");

      expect(result).toEqual({
        success: false,
        error: "Song not found",
      });
    });

    it("should return error on DB failure", async () => {
      mockDb.query.songs.findFirst.mockRejectedValue(
        new Error("DB error"),
      );

      const result = await invoke("delete-offline-song", "song-1");

      expect(result).toEqual({ success: false, error: "DB error" });
    });
  });
});
