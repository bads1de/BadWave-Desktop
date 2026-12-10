import { ipcMain } from "electron";

const capturedInserts: any[] = [];
const capturedDeletes: any[] = [];

const mockDb = {
  insert: jest.fn(() => ({
    values: jest.fn((v: any) => {
      capturedInserts.push(v);
      return {
        onConflictDoUpdate: jest.fn(() => ({
          run: jest.fn(() => ({})),
        })),
        onConflictDoNothing: jest.fn(() => ({
          run: jest.fn(() => ({})),
        })),
      };
    }),
  })),
  delete: jest.fn((table: any) => ({
    where: jest.fn((condition: any) => {
      capturedDeletes.push({ table, condition });
      return {
        run: jest.fn(() => ({})),
      };
    }),
  })),
  select: jest.fn(() => ({
    from: jest.fn(() => ({
      where: jest.fn(() => ({ all: jest.fn(() => []) })),
    })),
  })),
  transaction: jest.fn((fn: any) => fn()),
};

jest.mock("electron", () => ({
  ipcMain: {
    handle: jest.fn(),
  },
}));

jest.mock("@/electron/db/client", () => ({
  getDb: jest.fn(() => mockDb),
}));

jest.mock("@/electron/lib/error", () => ({
  getErrorMessage: jest.fn((e: unknown) =>
    e instanceof Error ? e.message : "error",
  ),
}));

jest.mock("@/electron/utils", () => ({
  normalizeId: (id: string) => id,
  toLocalPath: (p: string) => p,
}));

describe("electron/ipc/sync", () => {
  let handlers: Record<string, Function> = {};

  beforeEach(() => {
    jest.clearAllMocks();
    capturedInserts.length = 0;
    capturedDeletes.length = 0;
    handlers = {};
    (ipcMain.handle as jest.Mock).mockImplementation(
      (channel: string, listener: Function) => {
        handlers[channel] = listener;
      },
    );

    jest.isolateModules(() => {
      const { setupSyncHandlers } = require("@/electron/ipc/sync");
      setupSyncHandlers();
    });
  });

  const invoke = async (channel: string, ...args: any[]) => {
    const handler = handlers[channel];
    if (!handler) throw new Error(`No handler registered for ${channel}`);
    return handler({}, ...args);
  };

  describe("sync-playlists", () => {
    it("treats a missing user_id as an empty string, not the string 'undefined'", async () => {
      const result = await invoke("sync-playlists", [
        {
          id: "playlist-1",
          title: "My Playlist",
          is_public: false,
          created_at: "2024-01-01T00:00:00Z",
        },
      ]);

      expect(result.success).toBe(true);
      expect(capturedInserts.length).toBe(1);
      expect(capturedInserts[0][0].userId).toBe("");
      expect(capturedInserts[0][0].userId).not.toBe("undefined");
    });

    it("batches inserts so the SQLite 999-variable limit is never exceeded", async () => {
      const data = Array.from({ length: 200 }, (_, i) => ({
        id: `playlist-${i}`,
        title: `Playlist ${i}`,
        is_public: false,
        created_at: "2024-01-01T00:00:00Z",
      }));

      const result = await invoke("sync-playlists", data);

      expect(result.success).toBe(true);
      // 200 件 / バッチサイズ(50) = 4 回の INSERT に分割されるはず
      expect(capturedInserts.length).toBe(Math.ceil(200 / 50));
      capturedInserts.forEach((batch) =>
        expect(batch.length).toBeLessThanOrEqual(50),
      );
      const total = capturedInserts.reduce((n, b) => n + b.length, 0);
      expect(total).toBe(200);
    });

    it("returns empty success for an empty payload", async () => {
      const result = await invoke("sync-playlists", []);
      expect(result).toEqual({ success: true, count: 0 });
      expect(capturedInserts.length).toBe(0);
    });

    it("wraps playlist batch upsert in a transaction", async () => {
      const result = await invoke("sync-playlists", [
        {
          id: "playlist-1",
          title: "My Playlist",
          is_public: false,
          created_at: "2024-01-01T00:00:00Z",
        },
      ]);
      expect(result.success).toBe(true);
      expect(mockDb.transaction).toHaveBeenCalledTimes(1);
    });
  });

  describe("sync-songs-metadata", () => {
    it("wraps songs batch upsert in a transaction", async () => {
      const result = await invoke("sync-songs-metadata", [
        {
          id: "song-1",
          title: "Song 1",
          author: "Author 1",
          song_path: "https://example.com/1.mp3",
          image_path: "https://example.com/1.jpg",
          created_at: "2024-01-01T00:00:00Z",
        },
      ]);
      expect(result).toEqual({ success: true, count: 1 });
      expect(mockDb.transaction).toHaveBeenCalledTimes(1);
    });
  });

  describe("sync-playlist-songs", () => {
    it("deletes stale links even when songs list is empty without calling insert", async () => {
      const result = await invoke("sync-playlist-songs", {
        playlistId: "pl-1",
        songs: [],
      });
      expect(result).toEqual({ success: true, count: 0 });
      expect(capturedDeletes.length).toBe(1);
      expect(capturedInserts.length).toBe(0);
    });

    it("batches join inserts under 999 SQLite variable limit for 300 songs", async () => {
      const songs = Array.from({ length: 300 }, (_, i) => ({
        id: `song-${i}`,
        title: `Title ${i}`,
        author: "Author",
        song_path: `https://example.com/${i}.mp3`,
        image_path: `https://example.com/${i}.jpg`,
        created_at: "2024-01-01T00:00:00Z",
      }));

      const result = await invoke("sync-playlist-songs", {
        playlistId: "pl-1",
        songs,
      });

      expect(result).toEqual({ success: true, count: 300 });
      expect(capturedDeletes.length).toBe(1);
      capturedInserts.forEach((batch) => {
        expect(batch.length).toBeLessThanOrEqual(50);
      });
    });
  });

  describe("sync-liked-songs", () => {
    it("deletes stale likes when songs list is empty without calling insert", async () => {
      const result = await invoke("sync-liked-songs", {
        userId: "user-1",
        songs: [],
      });
      expect(result).toEqual({ success: true, count: 0 });
      expect(capturedDeletes.length).toBe(1);
      expect(capturedInserts.length).toBe(0);
    });

    it("batches liked_songs join inserts under 999 SQLite variable limit for 350 songs", async () => {
      const songs = Array.from({ length: 350 }, (_, i) => ({
        id: `song-${i}`,
        title: `Title ${i}`,
        author: "Author",
        song_path: `https://example.com/${i}.mp3`,
        image_path: `https://example.com/${i}.jpg`,
        created_at: "2024-01-01T00:00:00Z",
      }));

      const result = await invoke("sync-liked-songs", {
        userId: "user-1",
        songs,
      });

      expect(result).toEqual({ success: true, count: 350 });
      expect(capturedDeletes.length).toBe(1);
      capturedInserts.forEach((batch) => {
        expect(batch.length).toBeLessThanOrEqual(50);
      });
    });
  });
});
