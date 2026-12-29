/**
 * @jest-environment jsdom
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import useVisualizer from "@/hooks/visualizer/useVisualizer";
import { visualizer } from "@/libs/electron";
import type { VisualizerProgressEvent } from "@/types/local";

jest.mock("@/libs/electron", () => ({
  visualizer: {
    prepare: jest.fn(),
    start: jest.fn(),
    cancel: jest.fn(),
    openOutput: jest.fn(),
    selectImage: jest.fn(),
    onProgress: jest.fn(),
  },
}));

describe("useVisualizer", () => {
  let progressListener: ((event: VisualizerProgressEvent) => void) | null = null;

  beforeEach(() => {
    jest.clearAllMocks();
    progressListener = null;
    (visualizer.onProgress as jest.Mock).mockImplementation((cb) => {
      progressListener = cb;
      return () => {
        progressListener = null;
      };
    });
    (visualizer.prepare as jest.Mock).mockResolvedValue({
      success: true,
      previewUrl: "https://example.com/cover.jpg",
      audioAvailable: true,
      needsImage: false,
      available: true,
      savedCrop: { centerX: 0.35, centerY: 0.5, scale: 0.8 },
      savedOptions: { fps: 30, crf: 20, durationSec: 60, useGpu: false },
      defaultCrop: { centerX: 0.5, centerY: 0.5, scale: 1 },
      title: "Song One",
      author: "Artist One",
    });
    (visualizer.start as jest.Mock).mockResolvedValue({
      success: true,
      outputPath: "C:\\out\\song.mp4",
      seed: 123,
    });
    (visualizer.cancel as jest.Mock).mockResolvedValue({ success: true });
    (visualizer.selectImage as jest.Mock).mockResolvedValue({
      canceled: false,
      path: "C:\\img\\override.png",
      previewUrl: "badwave://file/C%3A%5Cimg%5Coverride.png",
    });
  });

  it("prepares song info, savedCrop, and savedOptions when opened", async () => {
    const { result } = renderHook(() =>
      useVisualizer({ songId: "song-1", isOpen: true }),
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(visualizer.prepare).toHaveBeenCalledWith("song-1");
    expect(result.current.previewUrl).toBe("https://example.com/cover.jpg");
    expect(result.current.title).toBe("Song One");
    expect(result.current.author).toBe("Artist One");
    expect(result.current.crop).toEqual({
      centerX: 0.35,
      centerY: 0.5,
      scale: 0.8,
    });
    expect(result.current.options).toMatchObject({
      size: 552,
      fps: 24,
      crf: 20,
      durationSec: 60,
      useGpu: false,
    });
  });

  it("resets previous song options/title/author when songId changes", async () => {
    (visualizer.prepare as jest.Mock)
      .mockResolvedValueOnce({
        success: true,
        previewUrl: "https://example.com/1.jpg",
        available: true,
        savedOptions: { fps: 30, crf: 23, durationSec: null },
        title: "First",
        author: "Alpha",
      })
      .mockResolvedValueOnce({
        success: true,
        previewUrl: "https://example.com/2.jpg",
        available: true,
        defaultCrop: { centerX: 0.5, centerY: 0.5, scale: 1 },
        title: "Second",
        author: "Beta",
      });

    const { result, rerender } = renderHook(
      ({ songId }) => useVisualizer({ songId, isOpen: true }),
      { initialProps: { songId: "song-1" } },
    );

    await waitFor(() => expect(result.current.title).toBe("First"));
    expect(result.current.options).toMatchObject({
      fps: 24,
      crf: 23,
      durationSec: null,
    });

    rerender({ songId: "song-2" });
    await waitFor(() => expect(result.current.title).toBe("Second"));

    expect(result.current.author).toBe("Beta");
    expect(result.current.options).toEqual({
      size: 552,
      fps: 24,
      durationSec: 30,
      crf: 18,
      useGpu: true,
    });
  });

  it("filters progress events by songId", async () => {
    const { result } = renderHook(() =>
      useVisualizer({ songId: "song-1", isOpen: true }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      progressListener?.({
        songId: "other-song",
        jobId: "j0",
        phase: "render",
        percent: 99,
      });
    });
    expect(result.current.progress).toBeNull();

    act(() => {
      progressListener?.({
        songId: "song-1",
        jobId: "j1",
        phase: "render",
        percent: 45,
      });
    });
    expect(result.current.progress).toMatchObject({
      songId: "song-1",
      percent: 45,
    });
  });

  it("computes cropValues on start and sends cancel with active jobId", async () => {
    let resolveStart!: (value: unknown) => void;
    (visualizer.start as jest.Mock).mockReturnValueOnce(
      new Promise((res) => {
        resolveStart = res;
      }),
    );

    const { result } = renderHook(() =>
      useVisualizer({ songId: "song-1", isOpen: true }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.setImageSize({ width: 1600, height: 900 });
      result.current.setCrop({ centerX: 0.5, centerY: 0.5, scale: 1 });
    });

    let startPromise!: Promise<unknown>;
    act(() => {
      startPromise = result.current.start();
    });

    expect(result.current.isGenerating).toBe(true);
    expect(visualizer.start).toHaveBeenCalledWith(
      expect.objectContaining({
        songId: "song-1",
        cropValues: { cropX: 0.5, cropY: 0.5, cropScale: 1 },
      }),
    );
    const jobId = (visualizer.start as jest.Mock).mock.calls[0][0].jobId;

    await act(async () => {
      await result.current.cancel();
    });
    expect(visualizer.cancel).toHaveBeenCalledWith(jobId);

    await act(async () => {
      resolveStart({ success: true, outputPath: "C:\\out\\done.mp4" });
      await startPromise;
    });
    expect(result.current.isGenerating).toBe(false);
    expect(result.current.result).toMatchObject({ success: true });
  });

  it("resets crop and sets imageOverridePath on selectImage", async () => {
    const { result } = renderHook(() =>
      useVisualizer({ songId: "song-1", isOpen: true }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.selectImage();
    });

    expect(result.current.imageOverridePath).toBe("C:\\img\\override.png");
    expect(result.current.crop).toEqual({
      centerX: 0.5,
      centerY: 0.5,
      scale: 1,
    });
    expect(result.current.imageSize).toBeNull();
  });

  it("ignores delayed start result after modal is closed", async () => {
    let resolveStart!: (value: unknown) => void;
    (visualizer.start as jest.Mock).mockReturnValueOnce(
      new Promise((res) => {
        resolveStart = res;
      }),
    );

    const { result, rerender } = renderHook(
      ({ isOpen }) => useVisualizer({ songId: "song-1", isOpen }),
      { initialProps: { isOpen: true } },
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.setImageSize({ width: 800, height: 800 });
    });

    let startPromise!: Promise<unknown>;
    act(() => {
      startPromise = result.current.start();
    });

    rerender({ isOpen: false });
    await act(async () => {
      resolveStart({ success: true, outputPath: "C:\\out\\stale.mp4" });
      await startPromise;
    });

    expect(result.current.result).toBeNull();
  });

  it("cancels active job when isOpen becomes false or hook unmounts", async () => {
    (visualizer.start as jest.Mock).mockReturnValueOnce(new Promise(() => {}));

    const { result, rerender } = renderHook(
      ({ isOpen }) => useVisualizer({ songId: "song-1", isOpen }),
      { initialProps: { isOpen: true } },
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.setImageSize({ width: 800, height: 800 });
    });
    act(() => {
      void result.current.start();
    });
    const closeJobId = (visualizer.start as jest.Mock).mock.calls[0][0].jobId;

    rerender({ isOpen: false });
    expect(visualizer.cancel).toHaveBeenCalledWith(closeJobId);

    (visualizer.cancel as jest.Mock).mockClear();
    (visualizer.start as jest.Mock).mockClear();
    (visualizer.start as jest.Mock).mockReturnValueOnce(new Promise(() => {}));

    const unmountCase = renderHook(() =>
      useVisualizer({ songId: "song-1", isOpen: true }),
    );
    await waitFor(() => expect(unmountCase.result.current.isLoading).toBe(false));
    act(() => {
      unmountCase.result.current.setImageSize({ width: 800, height: 800 });
    });
    act(() => {
      void unmountCase.result.current.start();
    });
    const unmountJobId = (visualizer.start as jest.Mock).mock.calls[0][0].jobId;

    unmountCase.unmount();
    expect(visualizer.cancel).toHaveBeenCalledWith(unmountJobId);
  });

  it("keeps imageSize and crop references stable when setImageSize is called with equal dimensions", async () => {
    const { result } = renderHook(() =>
      useVisualizer({ songId: "song-1", isOpen: true }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.setImageSize({ width: 1600, height: 900 });
    });
    const firstImageSize = result.current.imageSize;
    const firstCrop = result.current.crop;

    act(() => {
      result.current.setImageSize({ width: 1600, height: 900 });
    });
    expect(result.current.imageSize).toBe(firstImageSize);
    expect(result.current.crop).toBe(firstCrop);
  });
});
