import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "../../../electron/db/schema";
import { setupQueryHandlers } from "../../../electron/ipc/queries";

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

describe("electron/ipc/queries", () => {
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
      CREATE TABLE spotlights (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        description TEXT,
        genre TEXT,
        original_video_path TEXT,
        original_thumbnail_path TEXT,
        video_path TEXT,
        thumbnail_path TEXT,
        created_at TEXT,
        downloaded_at INTEGER
      );
      CREATE TABLE section_cache (
        key TEXT PRIMARY KEY,
        item_ids TEXT,
        updated_at INTEGER
      );
    `);

    setupQueryHandlers();
  });

  afterEach(() => {
    sqlite.close();
  });

  it("retrieves cached liked songs, playlists, playlist songs, song/playlist by id, and paginated songs", async () => {
    sqlite
      .prepare(
        `INSERT INTO songs (id, user_id, title, author, original_song_path, original_image_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("s1", "u1", "Song One", "Artist 1", "https://ex/1.mp3", "https://ex/1.jpg", "2024-01-01");
    sqlite
      .prepare(
        `INSERT INTO playlists (id, user_id, title, is_public, created_at) VALUES (?, ?, ?, ?, ?)`,
      )
      .run("p1", "u1", "Playlist One", 1, "2024-01-01");
    sqlite
      .prepare(
        `INSERT INTO playlist_songs (id, playlist_id, song_id, added_at) VALUES (?, ?, ?, ?)`,
      )
      .run("p1_s1", "p1", "s1", "2024-01-02");
    sqlite
      .prepare(`INSERT INTO liked_songs (user_id, song_id, liked_at) VALUES (?, ?, ?)`)
      .run("u1", "s1", "2024-01-03");

    const liked = await mockHandlers.get("get-cached-liked-songs")!(null, "u1");
    expect(liked).toHaveLength(1);
    expect(liked[0].id).toBe("s1");

    const pls = await mockHandlers.get("get-cached-playlists")!(null, "u1");
    expect(pls).toHaveLength(1);
    expect(pls[0].title).toBe("Playlist One");

    const plSongs = await mockHandlers.get("get-cached-playlist-songs")!(null, "p1");
    expect(plSongs).toHaveLength(1);
    expect(plSongs[0].id).toBe("s1");

    const song = await mockHandlers.get("get-song-by-id")!(null, "s1");
    expect(song?.title).toBe("Song One");

    const pl = await mockHandlers.get("get-playlist-by-id")!(null, "p1");
    expect(pl?.title).toBe("Playlist One");

    const total = await mockHandlers.get("get-songs-total-count")!(null);
    expect(total).toBe(1);

    const paginated = await mockHandlers.get("get-songs-paginated")!(null, {
      offset: 0,
      limit: 10,
    });
    expect(paginated).toHaveLength(1);
  });

  it("retrieves get-section-data with over 1000 ids without exceeding SQLite variable limit", async () => {
    const stmt = sqlite.prepare(
      `INSERT INTO songs (id, user_id, title, author, created_at) VALUES (?, ?, ?, ?, ?)`,
    );
    const ids: string[] = [];
    for (let i = 0; i < 1050; i++) {
      const id = `song-${i}`;
      ids.push(id);
      stmt.run(id, "u1", `Title ${i}`, "Author", "2024-01-01");
    }

    sqlite
      .prepare(`INSERT INTO section_cache (key, item_ids, updated_at) VALUES (?, ?, ?)`)
      .run("big_section", JSON.stringify(ids), Date.now());

    const result = await mockHandlers.get("get-section-data")!(null, {
      key: "big_section",
      type: "songs",
    });

    expect(result).toHaveLength(1050);
    expect(result[0].id).toBe("song-0");
    expect(result[1049].id).toBe("song-1049");
  });
});
