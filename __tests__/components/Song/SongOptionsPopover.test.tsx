/**
 * @jest-environment jsdom
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import SongOptionsPopover from "@/components/song/SongOptionsPopover";

const mockUseUser = jest.fn();
const mockUseNetworkStatus = jest.fn();
const mockUseDownloadSong = jest.fn();
const mockIsLocalSong = jest.fn();

jest.mock("@/hooks/auth/useUser", () => ({
  useUser: () => mockUseUser(),
}));

jest.mock("@/hooks/utils/useNetworkStatus", () => ({
  useNetworkStatus: () => mockUseNetworkStatus(),
}));

jest.mock("@/hooks/data/useDownload", () => () => ({
  fileUrl: "http://test.com/song.mp3",
}));

jest.mock("@/hooks/utils/useDownloadSong", () => () => mockUseDownloadSong());

jest.mock("@/components/LikeButton", () => ({
  __esModule: true,
  default: () => <div data-testid="like-button">Like</div>,
}));

jest.mock("@/components/playlist/DeletePlaylistSongsBtn", () => ({
  __esModule: true,
  default: () => <div data-testid="delete-playlist-song">Delete</div>,
}));

jest.mock("@/components/modals/DownloadPreviewModal", () => ({
  __esModule: true,
  default: ({
    isOpen,
    initialTab,
  }: {
    isOpen: boolean;
    initialTab?: string;
  }) => (
    <div
      data-testid="download-preview-modal"
      data-open={String(isOpen)}
      data-initial-tab={initialTab ?? ""}
    />
  ),
}));

jest.mock("@/libs/songUtils", () => ({
  ...jest.requireActual("@/libs/songUtils"),
  isLocalSong: (song: unknown) => mockIsLocalSong(song),
}));

const mockSong = {
  id: "song-1",
  title: "Test Song",
  author: "Test Artist",
  song_path: "/test.mp3",
  image_path: "/test.jpg",
};

describe("SongOptionsPopover", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseUser.mockReturnValue({ user: { id: "user-1" } });
    mockUseNetworkStatus.mockReturnValue({
      isOnline: true,
      wasOffline: false,
      isInitialized: true,
    });
    mockUseDownloadSong.mockReturnValue({
      download: jest.fn(),
      remove: jest.fn(),
      isDownloaded: false,
      isDownloading: false,
    });
    mockIsLocalSong.mockReturnValue(false);
  });

  it("should render options button with aria-label and not mount modal initially", () => {
    render(<SongOptionsPopover song={mockSong as any} />);
    expect(screen.getByLabelText("More Options")).toBeInTheDocument();
    expect(
      screen.queryByTestId("download-preview-modal"),
    ).not.toBeInTheDocument();
  });

  it("shows extract asset and save offline without render visualizer when online", () => {
    render(<SongOptionsPopover song={mockSong as any} />);
    expect(
      screen.queryByTestId("download-preview-modal"),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("More Options"));

    expect(screen.getByText("// EXTRACT_ASSET")).toBeInTheDocument();
    expect(screen.getByText("// SAVE_OFFLINE")).toBeInTheDocument();
    expect(screen.queryByText("// RENDER_VISUALIZER")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("// EXTRACT_ASSET"));
    const modal = screen.getByTestId("download-preview-modal");
    expect(modal).toHaveAttribute("data-open", "true");
    expect(modal).toHaveAttribute("data-initial-tab", "audio");
  });

  it("returns null when offline and song is neither downloaded nor local", () => {
    mockUseNetworkStatus.mockReturnValue({
      isOnline: false,
      wasOffline: true,
      isInitialized: true,
    });

    render(<SongOptionsPopover song={mockSong as any} />);
    expect(screen.queryByLabelText("More Options")).not.toBeInTheDocument();
  });

  it("shows extract asset and purge cache when offline for a downloaded song", () => {
    mockUseNetworkStatus.mockReturnValue({
      isOnline: false,
      wasOffline: true,
      isInitialized: true,
    });
    mockUseDownloadSong.mockReturnValue({
      download: jest.fn(),
      remove: jest.fn(),
      isDownloaded: true,
      isDownloading: false,
    });

    render(<SongOptionsPopover song={mockSong as any} />);
    fireEvent.click(screen.getByLabelText("More Options"));

    expect(screen.getByText("// EXTRACT_ASSET")).toBeInTheDocument();
    expect(screen.getByText("// PURGE_CACHE")).toBeInTheDocument();
    expect(screen.queryByText("// RENDER_VISUALIZER")).not.toBeInTheDocument();
    expect(screen.queryByText("// SAVE_OFFLINE")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("// EXTRACT_ASSET"));
    const modal = screen.getByTestId("download-preview-modal");
    expect(modal).toHaveAttribute("data-open", "true");
    expect(modal).toHaveAttribute("data-initial-tab", "visualizer");
  });

  it("shows only extract asset when offline for a local song", () => {
    mockUseNetworkStatus.mockReturnValue({
      isOnline: false,
      wasOffline: true,
      isInitialized: true,
    });
    mockIsLocalSong.mockReturnValue(true);

    render(<SongOptionsPopover song={mockSong as any} />);
    fireEvent.click(screen.getByLabelText("More Options"));

    expect(screen.getByText("// EXTRACT_ASSET")).toBeInTheDocument();
    expect(screen.queryByText("// RENDER_VISUALIZER")).not.toBeInTheDocument();
    expect(screen.queryByText("// PURGE_CACHE")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("// EXTRACT_ASSET"));
    const modal = screen.getByTestId("download-preview-modal");
    expect(modal).toHaveAttribute("data-open", "true");
    expect(modal).toHaveAttribute("data-initial-tab", "visualizer");
  });
});
