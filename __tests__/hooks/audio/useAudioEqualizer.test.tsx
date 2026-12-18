/**
 * @jest-environment jsdom
 */
import { renderHook, act, waitFor } from "@testing-library/react";
import useAudioEqualizer from "@/hooks/audio/useAudioEqualizer";
import useEqualizerStore from "@/hooks/stores/useEqualizerStore";
import { AudioEngine } from "@/libs/audio/AudioEngine";

// Mock AudioEngine
const mockFilter = { gain: { value: 0 } };
const mockReverbGain = { gain: { setTargetAtTime: jest.fn() } };
const mockContext = { currentTime: 100 };

const mockEngine = {
  isInitialized: true,
  filters: [mockFilter, mockFilter, mockFilter, mockFilter, mockFilter, mockFilter],
  reverbGainNode: mockReverbGain,
  context: mockContext,
  subscribeInitialized: jest.fn((cb: () => void) => {
    if (mockEngine.isInitialized) cb();
    return () => {};
  }),
};

jest.mock("@/libs/audio/AudioEngine", () => ({
  AudioEngine: {
    getInstance: jest.fn(() => mockEngine),
  },
}));

describe("useAudioEqualizer", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    act(() => {
      useEqualizerStore.setState({ isEnabled: true, bands: Array(6).fill({ freq: 100, gain: 5 }) });
    });
    mockFilter.gain.value = 0;
  });

  it("should apply equalizer bands when enabled", async () => {
    renderHook(() => useAudioEqualizer());

    await waitFor(() => {
      expect(mockFilter.gain.value).toBe(5);
    });
  });

  it("should set gain to 0 when disabled", async () => {
    act(() => {
      useEqualizerStore.setState({ isEnabled: false });
    });

    renderHook(() => useAudioEqualizer());

    await waitFor(() => {
      expect(mockFilter.gain.value).toBe(0);
    });
  });

  it("should apply equalizer bands once AudioEngine initializes asynchronously", async () => {
    let listener: (() => void) | null = null;
    mockEngine.isInitialized = false;
    mockEngine.subscribeInitialized.mockImplementation((cb: () => void) => {
      listener = cb;
      return () => {
        listener = null;
      };
    });

    renderHook(() => useAudioEqualizer());
    expect(mockFilter.gain.value).toBe(0);

    act(() => {
      mockEngine.isInitialized = true;
      listener?.();
    });

    await waitFor(() => {
      expect(mockFilter.gain.value).toBe(5);
    });
  });

  it("should call engine.setEqualizer when available for dynamic bypass", async () => {
    const mockSetEqualizer = jest.fn();
    mockEngine.isInitialized = true;
    (mockEngine as unknown as { setEqualizer?: jest.Mock }).setEqualizer =
      mockSetEqualizer;

    renderHook(() => useAudioEqualizer());

    await waitFor(() => {
      expect(mockSetEqualizer).toHaveBeenCalledWith(true, [5, 5, 5, 5, 5, 5]);
    });

    delete (mockEngine as unknown as { setEqualizer?: jest.Mock }).setEqualizer;
  });
});
