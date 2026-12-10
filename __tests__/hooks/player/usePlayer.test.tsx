import { act } from "@testing-library/react";
import usePlayer from "@/hooks/player/usePlayer";

describe("usePlayer (Zustand Store)", () => {
  beforeEach(() => {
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
});
