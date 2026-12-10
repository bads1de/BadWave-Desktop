import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "../../../electron/db/schema";
import { setupMutationHandlers } from "../../../electron/ipc/mutations";

const mockHandlers = new Map<string, (...args: any[]) => any>();

jest.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, listener: any) => {
      mockHandlers.set(channel, listener);
    },
  },
  app: {
    isPackaged: false,
    getAppPath: jest.fn().mockReturnValue("/test/path"),
    getPath: jest.fn().mockReturnValue("/test/path"),
  },
}));

let testDb: any;
jest.mock("../../../electron/db/client", () => ({
  getDb: () => testDb,
}));

describe("electron/ipc/mutations", () => {
  let sqlite: Database.Database;

  beforeEach(() => {
    mockHandlers.clear();
    sqlite = new Database(":memory:");
    testDb = drizzle(sqlite, { schema });

    sqlite.exec(`
      CREATE TABLE songs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        song_path TEXT,
        image_path TEXT,
        video_path TEXT,
        original_song_path TEXT,
        original_image_path TEXT,
        original_video_path TEXT,
        duration REAL,
        genre TEXT,
        lyrics TEXT,
        created_at TEXT,
        downloaded_at INTEGER,
        last_played_at INTEGER,
        play_count INTEGER DEFAULT 0,
        like_count INTEGER DEFAULT 0
      );
      CREATE TABLE playlists (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        image_path TEXT,
        is_public INTEGER DEFAULT 0,
        created_at TEXT
      );
      CREATE TABLE playlist_songs (
        id TEXT PRIMARY KEY,
        playlist_id TEXT NOT NULL,
        song_id TEXT NOT NULL,
        added_at TEXT
      );
      CREATE TABLE liked_songs (
        user_id TEXT NOT NULL,
        song_id TEXT NOT NULL,
        liked_at TEXT,
        PRIMARY KEY (user_id, song_id)
      );
    `);

    setupMutationHandlers();
  });

  afterEach(() => {
    sqlite.close();
  });

  it("handles add/get/remove liked song", async () => {
    const addRes = await mockHandlers.get("add-liked-song")!(null, {
      userId: "u1",
      songId: "s1",
    });
    expect(addRes).toEqual({ success: true });

    const status1 = await mockHandlers.get("get-like-status")!(null, {
      userId: "u1",
      songId: "s1",
    });
    expect(status1).toEqual({ isLiked: true });

    const removeRes = await mockHandlers.get("remove-liked-song")!(null, {
      userId: "u1",
      songId: "s1",
    });
    expect(removeRes).toEqual({ success: true });

    const status2 = await mockHandlers.get("get-like-status")!(null, {
      userId: "u1",
      songId: "s1",
    });
    expect(status2).toEqual({ isLiked: false });
  });

  it("handles add/remove playlist song", async () => {
    const addRes = await mockHandlers.get("add-playlist-song")!(null, {
      playlistId: "p1",
      songId: "s1",
    });
    expect(addRes).toEqual({ success: true });

    const row = sqlite
      .prepare("SELECT * FROM playlist_songs WHERE playlist_id = ? AND song_id = ?")
      .get("p1", "s1");
    expect(row).toBeDefined();

    const removeRes = await mockHandlers.get("remove-playlist-song")!(null, {
      playlistId: "p1",
      songId: "s1",
    });
    expect(removeRes).toEqual({ success: true });

    const after = sqlite
      .prepare("SELECT * FROM playlist_songs WHERE playlist_id = ? AND song_id = ?")
      .get("p1", "s1");
    expect(after).toBeUndefined();
  });
});
