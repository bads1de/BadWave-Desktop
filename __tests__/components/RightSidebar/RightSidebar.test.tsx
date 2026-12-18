import React from "react";
import { render, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import RightSidebar from "@/components/rightsidebar/RightSidebar";
import usePlayer from "@/hooks/player/usePlayer";
import useGetSongById from "@/hooks/data/useGetSongById";
import { store } from "@/libs/electron/index";
import { ELECTRON_STORE_KEYS } from "@/constants";

// モックの設定
jest.mock("@/hooks/player/usePlayer");
jest.mock("@/hooks/data/useGetSongById");
jest.mock("@/libs/electron", () => ({
  store: {
    get: jest.fn(),
    set: jest.fn(),
  },
  isElectron: jest.fn(() => true),
  electronAPI: {
    isElectron: jest.fn(() => true),
    offline: {
      checkStatus: jest.fn().mockResolvedValue({ isDownloaded: false }),
    },
    store: {
      get: jest.fn(),
      set: jest.fn(),
    },
  },
}));

// use-gestureのモック
jest.mock("@use-gesture/react", () => ({
  useDrag: jest.fn(() => () => ({})),
}));

const mockUsePlayer = usePlayer as jest.MockedFunction<typeof usePlayer>;
const mockUseGetSongById = useGetSongById as jest.MockedFunction<
  typeof useGetSongById
>;
const mockStore = store as jest.Mocked<typeof store>;

describe("RightSidebar - Close Feature", () => {
  const mockSong = {
    id: "song-1",
    title: "Test Song",
    author: "Test Artist",
    image_path: "/test.jpg",
    video_path: "/test.mp4",
  };

  beforeEach(() => {
    jest.clearAllMocks();

    mockUsePlayer.mockImplementation((selector?: (s: any) => any) => {
      const state = {
        activeId: "song-1",
        ids: ["song-1", "song-2"],
        isRepeating: false,
        isShuffling: false,
        shuffledIds: [],
        localSongs: new Map(),
        getNextSongId: () => "song-2",
        getLocalSong: () => null,
      };
      return selector ? selector(state) : state;
    });

    mockStore.get.mockResolvedValue(null);
    mockStore.set.mockResolvedValue(true);
  });

  describe("Sidebar State Persistence", () => {
    it("should load saved closed state on initial render", async () => {
      mockStore.get.mockImplementation((key: string) => {
        if (key === ELECTRON_STORE_KEYS.RIGHT_SIDEBAR_CLOSED) {
          return Promise.resolve(true);
        }
        return Promise.resolve(null);
      });

      mockUseGetSongById.mockReturnValue({
        song: mockSong,
        isLoading: false,
        error: null,
      } as any);

      render(
        <RightSidebar>
          <div>Main Content</div>
        </RightSidebar>
      );

      await waitFor(() => {
        expect(mockStore.get).toHaveBeenCalledWith(
          ELECTRON_STORE_KEYS.RIGHT_SIDEBAR_CLOSED
        );
      });
    });

    it("should save closed state when sidebar is closed", async () => {
      mockUseGetSongById.mockReturnValue({
        song: mockSong,
        isLoading: false,
        error: null,
      } as any);

      render(
        <RightSidebar>
          <div>Main Content</div>
        </RightSidebar>
      );

      await waitFor(() => {
        expect(mockStore.set).toHaveBeenCalled();
      });
    });
  });

  describe("Toggle Functionality", () => {
    it("should render toggle button when sidebar is closed", async () => {
      mockStore.get.mockImplementation((key: string) => {
        if (key === ELECTRON_STORE_KEYS.RIGHT_SIDEBAR_CLOSED) {
          return Promise.resolve(true);
        }
        return Promise.resolve(null);
      });

      mockUseGetSongById.mockReturnValue({
        song: mockSong,
        isLoading: false,
        error: null,
      } as any);

      const { container } = render(
        <RightSidebar>
          <div>Main Content</div>
        </RightSidebar>
      );

      await waitFor(() => {
        const toggleElement = container.querySelector(
          '[data-testid="sidebar-toggle"]'
        );
        expect(toggleElement).toBeInTheDocument();
      });
    });

    it("usePlayer を個別セレクタ付きでのみ購読する", async () => {
      mockUseGetSongById.mockReturnValue({
        song: mockSong,
        isLoading: false,
        error: null,
      } as any);

      render(
        <RightSidebar>
          <div>Main Content</div>
        </RightSidebar>
      );

      await waitFor(() => {
        expect(mockStore.set).toHaveBeenCalled();
      });

      expect(mockUsePlayer).toHaveBeenCalled();
      expect(
        mockUsePlayer.mock.calls.every(
          ([selector]) => typeof selector === "function",
        ),
      ).toBe(true);
    });
  });
});
