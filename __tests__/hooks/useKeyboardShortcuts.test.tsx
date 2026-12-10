/**
 * @jest-environment jsdom
 */
import { renderHook, act } from "@testing-library/react";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import useVolumeStore from "@/hooks/stores/useVolumeStore";
import usePlaybackStateStore from "@/hooks/stores/usePlaybackStateStore";
import { AudioEngine } from "@/libs/audio/AudioEngine";

const mockAudio = {
  paused: true,
  currentTime: 10,
  duration: 100,
  muted: false,
  play: jest.fn().mockResolvedValue(undefined),
  pause: jest.fn(),
};

const mockResumeContext = jest.fn().mockResolvedValue(undefined);

jest.mock("@/libs/audio/AudioEngine", () => ({
  AudioEngine: {
    getInstance: jest.fn(() => ({
      audio: mockAudio,
      resumeContext: mockResumeContext,
    })),
  },
}));

describe("useKeyboardShortcuts (Desktop)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAudio.paused = true;
    mockAudio.muted = false;
    act(() => {
      useVolumeStore.getState().setVolume(0.7);
      usePlaybackStateStore.getState().setIsRestoring(true);
    });
  });

  it("Space/K で再生するとき resumeContext と setIsRestoring(false) を呼ぶ", () => {
    renderHook(() => useKeyboardShortcuts());

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
    });

    expect(mockResumeContext).toHaveBeenCalled();
    expect(usePlaybackStateStore.getState().isRestoring).toBe(false);
    expect(mockAudio.play).toHaveBeenCalled();
  });

  it("M でミュートトグル時に useVolumeStore と音量を同期する", () => {
    renderHook(() => useKeyboardShortcuts());

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "m" }));
    });
    expect(useVolumeStore.getState().volume).toBe(0);
    expect(mockAudio.muted).toBe(true);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "M" }));
    });
    expect(useVolumeStore.getState().volume).toBe(0.7);
    expect(mockAudio.muted).toBe(false);
  });
});
