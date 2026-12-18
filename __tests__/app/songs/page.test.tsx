/**
 * @jest-environment jsdom
 */
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";

jest.mock("react", () => {
  const actual = jest.requireActual("react");
  return {
    ...actual,
    use: (input: { value?: unknown }) =>
      input && typeof input === "object" && "value" in input
        ? input.value
        : input,
  };
});
import SongPage from "@/app/songs/[id]/page";
import useGetSongById from "@/hooks/data/useGetSongById";
import { useUser } from "@/hooks/auth/useUser";
import useGetSongsByGenres from "@/hooks/data/useGetSongGenres";
import useAudioWaveStore from "@/hooks/audio/useAudioWave";
import useDownloadSong from "@/hooks/utils/useDownloadSong";
import useDownload from "@/hooks/data/useDownload";
import { useNetworkStatus } from "@/hooks/utils/useNetworkStatus";
import { electronAPI } from "@/libs/electron";
import { downloadFile } from "@/libs/utils";

jest.mock("next/image", () => ({
  __esModule: true,
  default: ({ alt, src }: { alt?: string; src?: string }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img alt={alt ?? ""} src={src ?? ""} />
  ),
}));

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({
    children,
    href,
  }: {
    children: React.ReactNode;
    href: string;
  }) => <a href={href}>{children}</a>,
}));

jest.mock("framer-motion", () => ({
  motion: {
    div: ({
      children,
      whileHover: _whileHover,
      initial: _initial,
      animate: _animate,
      exit: _exit,
      layoutId: _layoutId,
      ...rest
    }: React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>) => (
      <div {...rest}>{children}</div>
    ),
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

jest.mock("@/components/AudioWaveform", () => ({
  __esModule: true,
  default: () => <div data-testid="audio-waveform" />,
}));

jest.mock("@/components/modals/EditModal", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("@/components/modals/DownloadPreviewModal", () => ({
  __esModule: true,
  default: ({
    isOpen,
    initialTab,
    audioUrl,
    videoUrl,
    handleDownloadClick,
  }: {
    isOpen: boolean;
    initialTab?: string;
    audioUrl?: string;
    videoUrl?: string;
    handleDownloadClick: (type: "audio" | "video") => void;
  }) => (
    <div
      data-testid="download-preview-modal"
      data-open={String(isOpen)}
      data-initial-tab={initialTab ?? ""}
      data-audio-url={audioUrl ?? ""}
      data-video-url={videoUrl ?? ""}
    >
      <button type="button" onClick={() => handleDownloadClick("audio")}>
        音声DL
      </button>
      <button type="button" onClick={() => handleDownloadClick("video")}>
        動画DL
      </button>
    </div>
  ),
}));

jest.mock("@/hooks/data/useGetSongById");
jest.mock("@/hooks/auth/useUser");
jest.mock("@/hooks/data/useGetSongGenres");
jest.mock("@/hooks/audio/useAudioWave");
jest.mock("@/hooks/utils/useDownloadSong");
jest.mock("@/hooks/data/useDownload");
jest.mock("@/hooks/utils/useNetworkStatus");
jest.mock("@/libs/electron", () => ({
  electronAPI: {
    isElectron: jest.fn(),
  },
}));
jest.mock("@/libs/utils", () => ({
  ...jest.requireActual("@/libs/utils"),
  downloadFile: jest.fn().mockResolvedValue(undefined),
}));

const mockSong = {
  id: "song-1",
  title: "Moonlit Seiren",
  author: "S3XMAXMAN",
  song_path: "https://example.com/song.mp3",
  video_path: "https://example.com/video.mp4",
  image_path: "https://example.com/cover.jpg",
  genre: "Synth Wave",
  lyrics: "Test lyrics",
  count: 1,
  like_count: 0,
  user_id: "user-1",
  created_at: "2026-01-01",
};

describe("SongPage (individual song detail page)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useGetSongById as jest.Mock).mockReturnValue({ song: mockSong });
    (useUser as jest.Mock).mockReturnValue({ user: { id: "user-1" } });
    (useGetSongsByGenres as jest.Mock).mockReturnValue({ songGenres: [] });
    (useAudioWaveStore as unknown as jest.Mock).mockReturnValue({
      isPlaying: false,
      play: jest.fn(),
      pause: jest.fn(),
      currentSongId: null,
      initializeAudio: jest.fn(),
    });
    (useDownloadSong as jest.Mock).mockReturnValue({
      download: jest.fn(),
      remove: jest.fn(),
      isDownloading: false,
      isDownloaded: false,
    });
    (useDownload as jest.Mock).mockReturnValue({
      fileUrl: "https://example.com/resolved-song.mp3",
      isLoading: false,
      error: null,
    });
    (useNetworkStatus as jest.Mock).mockReturnValue({
      isOnline: true,
      wasOffline: false,
      isInitialized: true,
    });
    (electronAPI.isElectron as jest.Mock).mockReturnValue(true);
  });

  async function renderSongPage(id = "song-1") {
    const params = Object.assign(Promise.resolve({ id }), {
      value: { id },
    });
    render(<SongPage params={params} />);
  }

  it("renders EXTRACT_ASSET button instead of GET_ARCHIVE", async () => {
    await renderSongPage();

    expect(screen.getByRole("button", { name: /EXTRACT_ASSET/ })).toBeInTheDocument();
    expect(screen.queryByText("GET_ARCHIVE")).not.toBeInTheDocument();
  });

  it("opens PreviewDownloadModal on audio tab when online and handles audio/video downloads", async () => {
    await renderSongPage();

    const extractBtn = screen.getByRole("button", { name: /EXTRACT_ASSET/ });
    fireEvent.click(extractBtn);

    const modal = screen.getByTestId("download-preview-modal");
    expect(modal).toHaveAttribute("data-open", "true");
    expect(modal).toHaveAttribute("data-initial-tab", "audio");
    expect(modal).toHaveAttribute(
      "data-audio-url",
      "https://example.com/resolved-song.mp3",
    );
    expect(modal).toHaveAttribute(
      "data-video-url",
      "https://example.com/video.mp4",
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "音声DL" }));
    });
    expect(downloadFile).toHaveBeenCalledWith(
      "https://example.com/resolved-song.mp3",
      "Moonlit Seiren.mp3",
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "動画DL" }));
    });
    expect(downloadFile).toHaveBeenCalledWith(
      "https://example.com/video.mp4",
      "Moonlit Seiren.mp4",
    );
  });

  it("opens PreviewDownloadModal on visualizer tab when offline", async () => {
    (useNetworkStatus as jest.Mock).mockReturnValue({
      isOnline: false,
      wasOffline: true,
      isInitialized: true,
    });

    await renderSongPage();

    fireEvent.click(screen.getByRole("button", { name: /EXTRACT_ASSET/ }));

    const modal = screen.getByTestId("download-preview-modal");
    expect(modal).toHaveAttribute("data-open", "true");
    expect(modal).toHaveAttribute("data-initial-tab", "visualizer");
  });
});
