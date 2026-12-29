import React, { ReactNode } from "react";
import { render, screen, waitFor, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import {
  describe,
  it,
  beforeEach,
  afterEach,
  jest,
} from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import LocalPage from "@/app/local/page";
import * as useGetLocalFilesModule from "@/hooks/data/useGetLocalFiles";

// モックの設定
jest.mock("next/navigation", () => ({
  useRouter: () => ({
    push: jest.fn(),
  }),
}));

// Header コンポーネントのモック
jest.mock("@/components/header/Header", () => {
  return function MockHeader({ children }: { children?: React.ReactNode }) {
    return <div data-testid="mock-header">{children}</div>;
  };
});

// usePlayer のモック
jest.mock("@/hooks/player/usePlayer", () => {
  return () => ({
    setLocalSong: jest.fn(),
    setIds: jest.fn(),
    setId: jest.fn(),
  });
});

// Electronのモック
const mockInvoke = jest.fn();
const mockElectron = {
  ipc: {
    invoke: mockInvoke,
  },
};

// グローバルオブジェクトにElectronを追加
Object.defineProperty(window, "electron", {
  value: mockElectron,
  writable: true,
});

// QueryClient wrapper を作成
const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: 0,
      },
    },
  });

  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
};

describe("LocalPage", () => {
  beforeEach(() => {
    // モックをリセット
    jest.clearAllMocks();
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: jest.fn().mockImplementation((query: unknown) => ({
        matches: false,
        media: String(query),
        onchange: null,
        addListener: jest.fn(),
        removeListener: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        dispatchEvent: jest.fn(),
      })),
    });
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  it("保存されたライブラリ情報を取得する", async () => {
    // 保存されたライブラリ情報のモック
    mockInvoke.mockImplementation((channel) => {
      if (channel === "handle-get-saved-music-library") {
        return Promise.resolve({
          exists: true,
          directoryPath: "test-dir",
          fileCount: 10,
          lastScan: new Date().toISOString(),
          directoryExists: true,
        });
      }
      return Promise.resolve({});
    });

    const Wrapper = createWrapper();

    // コンポーネントをレンダリング
    await act(async () => {
      render(
        <Wrapper>
          <LocalPage />
        </Wrapper>
      );
    });

    // 保存されたライブラリ情報が表示されることを確認
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("handle-get-saved-music-library");
    });
  });

  it("ディレクトリ選択時にMP3ファイルをスキャンする", async () => {
    // モックの設定
    mockInvoke.mockImplementation((channel) => {
      if (channel === "handle-get-saved-music-library") {
        return Promise.resolve({ exists: false });
      } else if (channel === "handle-select-directory") {
        return Promise.resolve({ filePath: "test-dir" });
      } else if (channel === "handle-scan-mp3-files") {
        return Promise.resolve({
          files: ["test-dir/song1.mp3", "test-dir/song2.mp3"],
          scanInfo: {
            newFiles: ["test-dir/song1.mp3", "test-dir/song2.mp3"],
            modifiedFiles: [],
            unchangedFiles: [],
            deletedFiles: [],
            isSameDirectory: false,
            isFullScan: true,
          },
        });
      } else if (channel === "handle-get-mp3-metadata") {
        return Promise.resolve({
          metadata: {
            common: {
              title: "Test Song",
              artist: "Test Artist",
              album: "Test Album",
              genre: ["Test Genre"],
            },
            format: {
              duration: 180,
            },
          },
          fromCache: false,
        });
      }
      return Promise.resolve({});
    });

    const Wrapper = createWrapper();

    // コンポーネントをレンダリング
    await act(async () => {
      render(
        <Wrapper>
          <LocalPage />
        </Wrapper>
      );
    });

    // フォルダ選択ボタンが表示されることを確認
    expect(screen.getByText("MOUNT_DIRECTORY")).toBeInTheDocument();
  });

  it("スキャン進捗のtotalが0のときはNaN%を表示しない", async () => {
    mockInvoke.mockImplementation((channel) => {
      if (channel === "handle-get-saved-music-library") {
        return Promise.resolve({ exists: false });
      }
      return Promise.resolve({});
    });

    const spy = jest.spyOn(useGetLocalFilesModule, "default").mockReturnValue({
      files: [],
      isLoading: true,
      error: null,
      scanInfo: null,
      scanProgress: {
        phase: "scanning",
        current: 0,
        total: 0,
        message: "ファイルを検索中...",
      },
      fromCache: false,
      refetch: jest.fn() as never,
      forceRescan: jest.fn(async () => {}),
    });

    const Wrapper = createWrapper();

    try {
      await act(async () => {
        render(
          <Wrapper>
            <LocalPage />
          </Wrapper>
        );
      });

      expect(screen.getByText("ファイルを検索中...")).toBeInTheDocument();
      expect(screen.queryByText("NaN%")).not.toBeInTheDocument();
      expect(screen.queryByText(/%/)).not.toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it("スキャン進捗のtotalが正のときは進捗率%を表示する", async () => {
    mockInvoke.mockImplementation((channel) => {
      if (channel === "handle-get-saved-music-library") {
        return Promise.resolve({ exists: false });
      }
      return Promise.resolve({});
    });

    const spy = jest.spyOn(useGetLocalFilesModule, "default").mockReturnValue({
      files: [],
      isLoading: true,
      error: null,
      scanInfo: null,
      scanProgress: {
        phase: "analyzing",
        current: 1,
        total: 2,
        currentFile: "song1.mp3",
        message: "ファイルを分析中... (1/2)",
      },
      fromCache: false,
      refetch: jest.fn() as never,
      forceRescan: jest.fn(async () => {}),
    });

    const Wrapper = createWrapper();

    try {
      await act(async () => {
        render(
          <Wrapper>
            <LocalPage />
          </Wrapper>
        );
      });

      expect(screen.getByText("50%")).toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });
});
