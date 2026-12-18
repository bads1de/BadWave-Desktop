/**
 * @jest-environment jsdom
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import PreviewDownloadModal from "@/components/modals/DownloadPreviewModal";
import useVisualizer from "@/hooks/visualizer/useVisualizer";
import type { VisualizerCrop, VisualizerOptions } from "@/types/local";

jest.mock("@/hooks/visualizer/useVisualizer");
jest.mock("@/components/visualizer/CropEditor", () => ({
  __esModule: true,
  default: ({ imageUrl }: { imageUrl: string }) => (
    <div data-testid="crop-editor">{imageUrl}</div>
  ),
}));

const mockSong = {
  id: "song-1",
  title: "Test Song",
  author: "Test Artist",
  song_path: "https://example.com/song.mp3",
  image_path: "https://example.com/cover.jpg",
  user_id: "user-1",
  created_at: "2026-01-01",
};

const makeViz = (overrides: Record<string, unknown> = {}) => ({
  isLoading: false,
  error: null,
  available: true,
  previewUrl: "https://example.com/cover.jpg",
  needsImage: false,
  title: "Test Song",
  author: "Test Artist",
  crop: { centerX: 0.5, centerY: 0.5, scale: 1 } as VisualizerCrop,
  setCrop: jest.fn(),
  imageSize: { width: 1600, height: 900 },
  setImageSize: jest.fn(),
  imageOverridePath: null,
  selectImage: jest.fn(),
  options: {
    size: 552,
    fps: 24,
    durationSec: 30,
    crf: 18,
    useGpu: true,
  } as VisualizerOptions,
  setOptions: jest.fn(),
  isGenerating: false,
  progress: null,
  result: null,
  start: jest.fn(),
  cancel: jest.fn(),
  resetResult: jest.fn(),
  ...overrides,
});

describe("PreviewDownloadModal visualizer tab", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useVisualizer as unknown as jest.Mock).mockReturnValue(makeViz());
  });

  it("renders the fixed 552x552 visualizer UI without Radix missing description warnings", () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});

    render(
      <PreviewDownloadModal
        isOpen
        onClose={jest.fn()}
        song={mockSong as never}
        handleDownloadClick={jest.fn()}
        initialTab="visualizer"
      />,
    );

    expect(screen.getByText(/ASSET_EXTRACTION/)).toBeInTheDocument();
    expect(screen.getAllByText(/552×552/).length).toBeGreaterThan(0);
    expect(screen.getByText(/552×552 \/ 24fps/)).toBeInTheDocument();
    expect(screen.getByTestId("crop-editor")).toHaveTextContent(
      "https://example.com/cover.jpg",
    );
    expect(
      screen.getByRole("button", { name: /552×552 で生成する/ }),
    ).toBeInTheDocument();

    const missingDescWarnings = warnSpy.mock.calls.filter((args) =>
      String(args[0]).includes("Missing `Description`"),
    );
    expect(missingDescWarnings).toHaveLength(0);
    warnSpy.mockRestore();
  });

  it("collapses crop editor for square images and expands when clicking adjust", () => {
    (useVisualizer as unknown as jest.Mock).mockReturnValue(
      makeViz({
        imageSize: { width: 800, height: 800 },
        crop: { centerX: 0.5, centerY: 0.5, scale: 1 },
      }),
    );

    render(
      <PreviewDownloadModal
        isOpen
        onClose={jest.fn()}
        song={mockSong as never}
        handleDownloadClick={jest.fn()}
        initialTab="visualizer"
      />,
    );

    expect(screen.queryByTestId("crop-editor")).not.toBeInTheDocument();
    expect(screen.getByText(/正方形（全体表示）/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /クロップを調整/ }));
    expect(screen.getByTestId("crop-editor")).toBeInTheDocument();
  });

  it("keeps crop editor expanded when square image already has custom crop", () => {
    (useVisualizer as unknown as jest.Mock).mockReturnValue(
      makeViz({
        imageSize: { width: 800, height: 800 },
        crop: { centerX: 0.5, centerY: 0.5, scale: 0.7 },
      }),
    );

    render(
      <PreviewDownloadModal
        isOpen
        onClose={jest.fn()}
        song={mockSong as never}
        handleDownloadClick={jest.fn()}
        initialTab="visualizer"
      />,
    );

    expect(screen.getByTestId("crop-editor")).toBeInTheDocument();
  });

  it("updates advanced options (fps, crf, intensity, seed, themeColor) and shows full-length warning", () => {
    const setOptions = jest.fn();
    (useVisualizer as unknown as jest.Mock).mockReturnValue(
      makeViz({
        setOptions,
        options: {
          size: 552,
          fps: 24,
          durationSec: null,
          crf: 18,
          useGpu: true,
        },
      }),
    );

    render(
      <PreviewDownloadModal
        isOpen
        onClose={jest.fn()}
        song={mockSong as never}
        handleDownloadClick={jest.fn()}
        initialTab="visualizer"
      />,
    );

    expect(
      screen.getByText(/全編の生成には数分かかる場合があります/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /詳細設定/ }));

    expect(screen.queryByRole("button", { name: "30fps" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /標準 \(CRF 20\)/ }));
    expect(setOptions).toHaveBeenCalledWith({ crf: 20 });

    fireEvent.change(screen.getByLabelText("エフェクト強度"), {
      target: { value: "1.2" },
    });
    expect(setOptions).toHaveBeenCalledWith({ intensity: 1.2 });

    fireEvent.change(screen.getByLabelText("シード"), {
      target: { value: "777" },
    });
    expect(setOptions).toHaveBeenCalledWith({ seed: 777 });

    fireEvent.change(screen.getByLabelText("シード"), {
      target: { value: "9999999999" },
    });
    expect(setOptions).toHaveBeenCalledWith({ seed: 2147483647 });

    fireEvent.click(screen.getByLabelText("テーマ色を手動指定"));
    expect(setOptions).toHaveBeenCalledWith({ themeColor: "#F7F5F1" });
  });

  it("delays useVisualizer prepare until the visualizer tab is opened", () => {
    render(
      <PreviewDownloadModal
        isOpen
        onClose={jest.fn()}
        song={mockSong as never}
        handleDownloadClick={jest.fn()}
        initialTab="audio"
      />,
    );

    expect(useVisualizer).toHaveBeenLastCalledWith({
      songId: "song-1",
      isOpen: false,
    });

    const vizTab = screen.getByRole("tab", { name: /ビジュアライザー/ });
    fireEvent.mouseDown(vizTab);
    fireEvent.click(vizTab);

    expect(useVisualizer).toHaveBeenLastCalledWith({
      songId: "song-1",
      isOpen: true,
    });
  });

  it("starts generation", () => {
    const start = jest.fn().mockResolvedValue({ success: true });
    (useVisualizer as unknown as jest.Mock).mockReturnValue(
      makeViz({ start }),
    );

    render(
      <PreviewDownloadModal
        isOpen
        onClose={jest.fn()}
        song={mockSong as never}
        handleDownloadClick={jest.fn()}
        initialTab="visualizer"
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /552×552 で生成する/ }),
    );
    expect(start).toHaveBeenCalled();
  });

  it("shows progress with aria-live and cancel, and confirms before closing while generating", () => {
    const cancel = jest.fn();
    const onClose = jest.fn();
    (useVisualizer as unknown as jest.Mock).mockReturnValue(
      makeViz({
        isGenerating: true,
        progress: { phase: "render", percent: 42 },
        cancel,
      }),
    );

    render(
      <PreviewDownloadModal
        isOpen
        onClose={onClose}
        song={mockSong as never}
        handleDownloadClick={jest.fn()}
        initialTab="visualizer"
      />,
    );

    expect(screen.getByText("42%")).toBeInTheDocument();
    expect(screen.getByText(/フレームを描画中/)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");

    const confirmSpy = jest
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);

    const closeBtn = screen.getByRole("button", { name: "閉じる" });
    fireEvent.click(closeBtn);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(closeBtn);
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    confirmSpy.mockRestore();

    fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("shows success and opens the output folder or plays the output video", () => {
    (useVisualizer as unknown as jest.Mock).mockReturnValue(
      makeViz({
        result: { success: true, outputPath: "C:\\out\\video.mp4" },
        progress: { phase: "done", percent: 100 },
      }),
    );
    render(
      <PreviewDownloadModal
        isOpen
        onClose={jest.fn()}
        song={mockSong as never}
        handleDownloadClick={jest.fn()}
        initialTab="visualizer"
      />,
    );

    expect(screen.getByText(/動画を保存しました/)).toBeInTheDocument();
    expect(screen.getByText(/C:\\out\\video\.mp4/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /フォルダを開く/ }));
    expect(window.electron.visualizer.openOutput).toHaveBeenCalledWith(
      "C:\\out\\video.mp4",
      "folder",
    );

    fireEvent.click(screen.getByRole("button", { name: /再生する/ }));
    expect(window.electron.visualizer.openOutput).toHaveBeenCalledWith(
      "C:\\out\\video.mp4",
      "play",
    );
  });

  it("shows an error", () => {
    (useVisualizer as unknown as jest.Mock).mockReturnValue(
      makeViz({ error: "画像がありません" }),
    );

    render(
      <PreviewDownloadModal
        isOpen
        onClose={jest.fn()}
        song={mockSong as never}
        handleDownloadClick={jest.fn()}
        initialTab="visualizer"
      />,
    );

    expect(screen.getByText("画像がありません")).toBeInTheDocument();
  });
});
