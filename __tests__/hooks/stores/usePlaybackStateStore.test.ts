/**
 * @jest-environment jsdom
 */
import usePlaybackStateStore from "@/hooks/stores/usePlaybackStateStore";
import { act } from "@testing-library/react";

describe("usePlaybackStateStore", () => {
  beforeEach(() => {
    act(() => {
      usePlaybackStateStore.getState().clearPlaybackState();
    });
  });

  it("should save playback state", () => {
    act(() => {
      usePlaybackStateStore.getState().savePlaybackState("song-1", 100, ["song-1", "song-2"]);
    });

    const state = usePlaybackStateStore.getState();
    expect(state.songId).toBe("song-1");
    expect(state.position).toBe(100);
    expect(state.playlist).toEqual(["song-1", "song-2"]);
  });

  it("should update position", () => {
    act(() => {
      usePlaybackStateStore.getState().savePlaybackState("song-1", 100);
      usePlaybackStateStore.getState().updatePosition(150);
    });

    expect(usePlaybackStateStore.getState().position).toBe(150);
  });

  it("should clear playback state", () => {
    act(() => {
      usePlaybackStateStore.getState().savePlaybackState("song-1", 100);
      usePlaybackStateStore.getState().clearPlaybackState();
    });

    expect(usePlaybackStateStore.getState().songId).toBeNull();
    expect(usePlaybackStateStore.getState().position).toBe(0);
  });

  it("should exclude hasHydrated and isRestoring from persisted partialize", () => {
    act(() => {
      usePlaybackStateStore.getState().setHasHydrated(true);
      usePlaybackStateStore.getState().setIsRestoring(true);
      usePlaybackStateStore
        .getState()
        .savePlaybackState("song-1", 42, ["song-1"]);
    });

    const raw = window.localStorage.getItem("badwave-playback-state");
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect(parsed.state.songId).toBe("song-1");
    expect(parsed.state).not.toHaveProperty("hasHydrated");
    expect(parsed.state).not.toHaveProperty("isRestoring");
  });
});
