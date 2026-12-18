/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import LyricsModal from "@/components/modals/LyricsModal/LyricsModal";
import PlayerContent from "@/components/player/PlayerContent";
import { Playlist, Song } from "@/types";

const mockUseAudioPlayer = jest.fn((..._args: unknown[]) => ({
  formattedCurrentTime: "0:30",
  formattedDuration: "3:30",
  currentTime: 30,
  duration: 210,
  isPlaying: false,
  handlePlay: jest.fn(),
  handleSeek: jest.fn(),
  onPlayNext: jest.fn(),
  onPlayPrevious: jest.fn(),
  toggleRepeat: jest.fn(),
  toggleShuffle: jest.fn(),
  isRepeating: false,
  isShuffling: false,
}));

jest.mock("@/hooks/audio/useAudioPlayer", () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockUseAudioPlayer(...args),
}));

let mockModalIsOpen = true;
const mockOpenModal = jest.fn();
const mockCloseModal = jest.fn();

jest.mock("@/hooks/stores/useLyricsModalStore", () => ({
  __esModule: true,
  default: (selector?: (s: any) => any) => {
    const state = {
      isOpen: mockModalIsOpen,
      openModal: mockOpenModal,
      closeModal: mockCloseModal,
    };
    return selector ? selector(state) : state;
  },
}));

jest.mock("@/hooks/stores/useLyricsStore", () => ({
  __esModule: true,
  default: (selector?: (s: any) => any) => {
    const state = { toggleLyrics: jest.fn() };
    return selector ? selector(state) : state;
  },
}));

jest.mock("@/hooks/audio/useAudioEqualizer", () => () => {});
jest.mock("@/hooks/audio/usePlaybackRate", () => () => {});
jest.mock("@/hooks/audio/useAudioEffects", () => () => {});
jest.mock("@/hooks/utils/useDiscordRpc", () => ({
  useDiscordRpc: () => ({}),
}));
jest.mock("@/hooks/utils/useMiniPlayerSync", () => ({
  useMiniPlayerSync: () => ({}),
}));
jest.mock("@/hooks/utils/useMediaControl", () => ({
  useMediaControl: () => ({}),
}));
jest.mock("@/components/lyrics/SyncedLyrics", () => () => (
  <div data-testid="synced-lyrics" />
));
jest.mock("@/components/modals/LyricsModal/LyricsModalArtwork", () => () => (
  <div data-testid="lyrics-artwork" />
));
jest.mock("@/components/song/MediaItem", () => () => (
  <div data-testid="media-item" />
));
jest.mock("@/components/player/Seekbar", () => () => (
  <div data-testid="seekbar" />
));
jest.mock("@/components/player/VolumeControl", () => () => (
  <div data-testid="volume-control" />
));
jest.mock("@/components/player/MiniPlayerButton", () => () => (
  <div data-testid="mini-player-btn" />
));
jest.mock("@/components/player/AudioSettingsButton", () => () => (
  <div data-testid="audio-settings" />
));
jest.mock("@/components/common/DisabledOverlay", () => ({ children }: any) => (
  <>{children}</>
));
jest.mock("@/components/LikeButton", () => () => (
  <div data-testid="like-button" />
));
jest.mock("@/components/playlist/AddPlaylist", () => () => (
  <div data-testid="add-playlist" />
));

const mockSong: Song = {
  id: "song-1",
  title: "Test Song",
  author: "Test Artist",
  song_path: "https://example.com/test.mp3",
  image_path: "https://example.com/test.jpg",
  count: "10",
  like_count: "2",
  genre: "Pop",
  created_at: "2024-01-01",
  user_id: "user-1",
  lyrics: "[00:01.00]Hello",
};

const mockPlaylists: Playlist[] = [];

describe("LyricsModal (Single useAudioPlayer integration)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockModalIsOpen = true;
  });

  it("LyricsModal 単体を開いても useAudioPlayer を呼び出さない", () => {
    render(
      <LyricsModal
        song={mockSong}
        isPlaying={false}
        currentTime={0}
        duration={210}
        formattedCurrentTime="0:00"
        formattedDuration="3:30"
        handlePlay={jest.fn()}
        handleSeek={jest.fn()}
        onPlayNext={jest.fn()}
        onPlayPrevious={jest.fn()}
      />
    );

    expect(mockUseAudioPlayer).not.toHaveBeenCalled();
  });

  it("渡された再生コントロールコールバックがボタンクリックで呼ばれる", () => {
    const handlePlay = jest.fn();
    const onPlayNext = jest.fn();
    const onPlayPrevious = jest.fn();

    render(
      <LyricsModal
        song={mockSong}
        isPlaying={false}
        currentTime={30}
        duration={210}
        formattedCurrentTime="0:30"
        formattedDuration="3:30"
        handlePlay={handlePlay}
        handleSeek={jest.fn()}
        onPlayNext={onPlayNext}
        onPlayPrevious={onPlayPrevious}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));

    expect(handlePlay).toHaveBeenCalledTimes(1);
    expect(onPlayNext).toHaveBeenCalledTimes(1);
    expect(onPlayPrevious).toHaveBeenCalledTimes(1);
  });

  it("PlayerContent 描画時は LyricsModal を含めても useAudioPlayer が 1 回だけ呼ばれる", () => {
    render(<PlayerContent song={mockSong} playlists={mockPlaylists} />);

    expect(mockUseAudioPlayer).toHaveBeenCalledTimes(1);
  });

  it("isOpen が false のときはモーダル中身（SyncedLyrics / コントロール）をマウントしない", () => {
    mockModalIsOpen = false;

    render(
      <LyricsModal
        song={mockSong}
        isPlaying={false}
        duration={210}
        formattedDuration="3:30"
        handlePlay={jest.fn()}
        handleSeek={jest.fn()}
        onPlayNext={jest.fn()}
        onPlayPrevious={jest.fn()}
      />
    );

    expect(screen.queryByTestId("synced-lyrics")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Play" }),
    ).not.toBeInTheDocument();
  });
});
