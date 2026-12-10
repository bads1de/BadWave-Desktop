import { mapSyncSongToRow } from "../../../electron/utils/syncMapper";
import type { SongForSync } from "../../../types";

describe("electron/utils/syncMapper", () => {
  it("preserves existing downloaded fields and stats/createdAt when omitted in input", () => {
    const song: SongForSync = {
      id: "song-1",
      title: "Updated Title",
      author: "Updated Author",
      song_path: "https://example.com/song.mp3",
      image_path: "https://example.com/image.jpg",
      created_at: "",
    };

    const existing = {
      songPath: "badwave://file/local.mp3",
      imagePath: "badwave://file/local.jpg",
      videoPath: null,
      downloadedAt: new Date("2024-01-01T00:00:00Z"),
      duration: 185,
      playCount: 42,
      likeCount: 7,
      createdAt: "2024-01-01T00:00:00Z",
    };

    const row = mapSyncSongToRow(song, existing);
    expect(row.songPath).toBe("badwave://file/local.mp3");
    expect(row.duration).toBe(185);
    expect(row.playCount).toBe(42);
    expect(row.likeCount).toBe(7);
    expect(row.createdAt).toBe("2024-01-01T00:00:00Z");
  });
});
