import { act } from "@testing-library/react";
import usePlayer, {
  MAX_PERSISTED_LOCAL_SONGS,
  selectPersistedLocalSongs,
} from "@/hooks/player/usePlayer";

describe("usePlayer (Zustand Store)", () => {
  beforeEach(() => {
    localStorage.clear();
    act(() => {
      usePlayer.getState().reset();
    });
  });

  it("初期状態が正しい", () => {
    const state = usePlayer.getState();
    expect(state.ids).toEqual([]);
    expect(state.activeId).toBeUndefined();
    expect(state.isRepeating).toBe(false);
    expect(state.isShuffling).toBe(false);
  });

  it("IDを設定できる", () => {
    act(() => {
      usePlayer.getState().setId("song-1");
    });
    expect(usePlayer.getState().activeId).toBe("song-1");
  });

  it("IDリストを設定できる", () => {
    const ids = ["song-1", "song-2", "song-3"];
    act(() => {
      usePlayer.getState().setIds(ids);
    });
    expect(usePlayer.getState().ids).toEqual(ids);
  });

  it("リピート状態を切り替えられる", () => {
    act(() => {
      usePlayer.getState().toggleRepeat();
    });
    expect(usePlayer.getState().isRepeating).toBe(true);
    act(() => {
      usePlayer.getState().toggleRepeat();
    });
    expect(usePlayer.getState().isRepeating).toBe(false);
  });

  it("次の曲のIDを正しく取得できる", () => {
    const ids = ["song-1", "song-2", "song-3"];
    act(() => {
      usePlayer.getState().setIds(ids);
      usePlayer.getState().setId("song-1");
    });

    expect(usePlayer.getState().getNextSongId()).toBe("song-2");

    act(() => {
      usePlayer.getState().setId("song-3");
    });

    // 最後の曲の次は最初の曲（ループ）
    expect(usePlayer.getState().getNextSongId()).toBe("song-1");
  });

  it("リピート時は次の曲も同じIDになる", () => {
    const ids = ["song-1", "song-2"];
    act(() => {
      usePlayer.getState().setIds(ids);
      usePlayer.getState().setId("song-1");
      usePlayer.getState().toggleRepeat();
    });

    expect(usePlayer.getState().getNextSongId()).toBe("song-1");
  });

  it("シャッフル状態を切り替えられる", () => {
    const ids = ["song-1", "song-2", "song-3", "song-4", "song-5"];
    act(() => {
      usePlayer.getState().setIds(ids);
      usePlayer.getState().toggleShuffle();
    });

    const state = usePlayer.getState();
    expect(state.isShuffling).toBe(true);
    expect(state.shuffledIds).toHaveLength(ids.length);
    // IDsの中身が漏れなく含まれていることを確認
    expect(new Set(state.shuffledIds)).toEqual(new Set(ids));
  });

  it("シャッフル時の次の曲のIDを正しく取得できる", () => {
    const ids = ["song-1", "song-2", "song-3"];
    act(() => {
      usePlayer.getState().setIds(ids);
      usePlayer.getState().toggleShuffle();
      // シャッフル後のリストを取得
      const shuffledIds = usePlayer.getState().shuffledIds;
      usePlayer.getState().setId(shuffledIds[0]);
    });

    const shuffledIds = usePlayer.getState().shuffledIds;
    expect(usePlayer.getState().getNextSongId()).toBe(shuffledIds[1]);
  });

  it("ローカルソングを保存・取得できる", () => {
    const song = { id: "song-1", title: "Test", author: "Artist" } as any;
    act(() => {
      usePlayer.getState().setLocalSong(song);
    });
    expect(usePlayer.getState().getLocalSong("song-1")).toEqual(song);
  });

  it("playSongWithData で一括設定できる", () => {
    const song = { id: "song-1", title: "Test" } as any;
    const ids = ["song-1", "song-2"];
    act(() => {
      usePlayer.getState().playSongWithData(song, ids);
    });
    expect(usePlayer.getState().activeId).toBe("song-1");
    expect(usePlayer.getState().ids).toEqual(ids);
    expect(usePlayer.getState().getLocalSong("song-1")).toEqual(song);
  });

  it("setIsLoading / setHasHydrated / play を実行できる", () => {
    act(() => {
      usePlayer.getState().setIsLoading(true);
      usePlayer.getState().setHasHydrated(true);
      usePlayer.getState().play();
    });
    const state = usePlayer.getState();
    expect(state.isLoading).toBe(true);
    expect(state.hasHydrated).toBe(true);
  });

  it("setLocalSongs で複数曲を一括保存できる", () => {
    const songs = [
      { id: "song-1", title: "Test 1" },
      { id: "song-2", title: "Test 2" },
      { id: "song-3", title: "Test 3" },
    ] as any[];
    act(() => {
      usePlayer.getState().setLocalSongs(songs);
    });
    expect(usePlayer.getState().getLocalSong("song-1")).toEqual(songs[0]);
    expect(usePlayer.getState().getLocalSong("song-2")).toEqual(songs[1]);
    expect(usePlayer.getState().getLocalSong("song-3")).toEqual(songs[2]);
  });

  it("Supabase由来の数値IDも文字列に揃えて保持する", () => {
    // 数値と文字列が混ざると getNextSongId の `id === activeId` が一致しなくなる
    const song = { id: 104, title: "Scroll Back" } as any;

    act(() => {
      usePlayer.getState().playSongWithData(song, [104, 93] as any);
    });

    const state = usePlayer.getState();
    expect(state.activeId).toBe("104");
    expect(state.ids).toEqual(["104", "93"]);
    expect(state.getLocalSong("104")?.title).toBe("Scroll Back");
    expect(state.getNextSongId()).toBe("93");

    act(() => {
      usePlayer.getState().setIds([104, 93] as any);
      usePlayer.getState().setId(104 as any);
    });
    expect(usePlayer.getState().ids).toEqual(["104", "93"]);
    expect(usePlayer.getState().activeId).toBe("104");
  });

  it("getNextSongId でエッジケースを処理できる", () => {
    // 空リスト
    expect(usePlayer.getState().getNextSongId()).toBeUndefined();

    act(() => {
      usePlayer.getState().setIds(["song-1"]);
      usePlayer.getState().setId("not-in-list");
    });
    expect(usePlayer.getState().getNextSongId()).toBeUndefined();
  });

  it("シャッフル中に setIds を呼ぶと shuffledIds を再生成し reset でクリアする", () => {
    act(() => {
      usePlayer.getState().setIds(["a", "b", "c"]);
      usePlayer.getState().toggleShuffle();
    });
    expect(new Set(usePlayer.getState().shuffledIds)).toEqual(new Set(["a", "b", "c"]));

    act(() => {
      usePlayer.getState().setIds(["x", "y"]);
    });
    expect(new Set(usePlayer.getState().shuffledIds)).toEqual(new Set(["x", "y"]));

    act(() => {
      usePlayer.getState().reset();
    });
    expect(usePlayer.getState().shuffledIds).toEqual([]);
    expect(usePlayer.getState().isShuffling).toBe(false);
  });

  describe("selectPersistedLocalSongs & persist", () => {
    it("オンライン曲（UUID 等）は永続化対象から除外する", () => {
      const onlineSong = {
        id: "550e8400-e29b-41d4-a716-446655440000",
        title: "Online Song",
      } as any;
      const localSongs = new Map([[onlineSong.id, onlineSong]]);

      const entries = selectPersistedLocalSongs({
        activeId: onlineSong.id,
        ids: [onlineSong.id],
        localSongs,
      });

      expect(entries).toEqual([]);
    });

    it("ローカル曲 (local_...) のうち activeId と現在キュー (ids) の曲のみ永続化し、キュー外の古い曲は除外する", () => {
      const activeLocal = { id: "local_active", title: "Active" } as any;
      const queuedLocal = { id: "local_queued", title: "Queued" } as any;
      const staleLocal = { id: "local_stale", title: "Stale" } as any;
      const localSongs = new Map([
        [activeLocal.id, activeLocal],
        [queuedLocal.id, queuedLocal],
        [staleLocal.id, staleLocal],
      ]);

      const entries = selectPersistedLocalSongs({
        activeId: activeLocal.id,
        ids: [queuedLocal.id, activeLocal.id],
        localSongs,
      });

      expect(entries).toEqual([
        [activeLocal.id, { id: "local_active", title: "Active" }],
        [queuedLocal.id, { id: "local_queued", title: "Queued" }],
      ]);
    });

    it("activeId を最優先で含め、合計件数を maxEntries 以下にキャップする", () => {
      const localSongs = new Map<string, any>();
      const ids: string[] = [];
      for (let i = 0; i < 10; i++) {
        const id = `local_${i}`;
        localSongs.set(id, { id, title: `Song ${i}` });
        ids.push(id);
      }

      const entries = selectPersistedLocalSongs(
        {
          activeId: "local_9",
          ids,
          localSongs,
        },
        3,
      );

      expect(entries).toHaveLength(3);
      expect(entries.map(([id]) => id)).toEqual([
        "local_9",
        "local_0",
        "local_1",
      ]);
      expect(MAX_PERSISTED_LOCAL_SONGS).toBe(100);
    });

    it("永続化時に lyrics フィールドを除外し、元のオブジェクトは変更しない", () => {
      const localSong = {
        id: "local_1",
        title: "With Lyrics",
        lyrics: "[00:01.00]Huge lyrics text...",
      } as any;
      const localSongs = new Map([[localSong.id, localSong]]);

      const entries = selectPersistedLocalSongs({
        activeId: localSong.id,
        ids: [localSong.id],
        localSongs,
      });

      expect(entries).toEqual([
        ["local_1", { id: "local_1", title: "With Lyrics" }],
      ]);
      expect((entries[0][1] as any).lyrics).toBeUndefined();
      expect(localSong.lyrics).toBe("[00:01.00]Huge lyrics text...");
    });

    it("localStorage (badwave-player) にオンライン曲が保存されず、キュー内ローカル曲のみ保存される", () => {
      const onlineSong = {
        id: "uuid-online-1",
        title: "Online",
        lyrics: "online lyrics",
      } as any;
      const localSong = {
        id: "local_track_1",
        title: "Local",
        lyrics: "local lyrics",
      } as any;

      act(() => {
        usePlayer.getState().setLocalSong({ id: "local_stale_old", title: "Old" } as any);
        usePlayer.getState().playSongWithData(onlineSong, [onlineSong.id, localSong.id]);
        usePlayer.getState().setLocalSong(localSong);
      });

      const raw = localStorage.getItem("badwave-player");
      expect(raw).not.toBeNull();
      const parsed = JSON.parse(raw!);
      expect(parsed.state.localSongs).toEqual([
        ["local_track_1", { id: "local_track_1", title: "Local" }],
      ]);
    });
  });
});
