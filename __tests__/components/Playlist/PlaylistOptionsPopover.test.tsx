/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import PlaylistOptionsPopover from "@/components/playlist/PlaylistOptionsPopover";
import { CACHED_QUERIES, ROUTES } from "@/constants";
import toast from "react-hot-toast";
import { useRouter } from "next/navigation";
import { ERROR_MESSAGES } from "@/constants/errorMessages";

const mockFrom = jest.fn();
jest.mock("@/libs/supabase/client", () => ({
  createClient: () => ({
    from: mockFrom,
  }),
}));

const mockUser = { id: "user-1" };
jest.mock("@/hooks/auth/useUser", () => ({
  useUser: () => ({ user: mockUser }),
}));

jest.mock("react-hot-toast");
jest.mock("next/navigation", () => ({
  useRouter: jest.fn(),
}));

const createTestContext = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return {
    queryClient,
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  };
};

describe("PlaylistOptionsPopover", () => {
  const mockPush = jest.fn();
  const mockRefresh = jest.fn();
  const playlistId = "pl-1";
  const userPlaylistsKey = [CACHED_QUERIES.playlists, "user", "user-1"] as const;
  const playlistDetailKey = [CACHED_QUERIES.playlists, playlistId] as const;

  beforeEach(() => {
    jest.clearAllMocks();
    (useRouter as jest.Mock).mockReturnValue({
      push: mockPush,
      refresh: mockRefresh,
    });
  });

  const openPopover = (ui: ReturnType<typeof render>) => {
    fireEvent.click(ui.getByLabelText("More Options"));
  };

  it("名前変更時にユーザー別一覧キーと詳細キーを楽観更新し、他サブクエリをキャンセルしない", async () => {
    let resolveUpdate!: (val: { error: null }) => void;
    const mockEqUser = jest.fn(
      () =>
        new Promise<{ error: null }>((resolve) => {
          resolveUpdate = resolve;
        })
    );
    const mockEqId = jest.fn(() => ({ eq: mockEqUser }));
    const mockUpdate = jest.fn(() => ({ eq: mockEqId }));
    mockFrom.mockReturnValue({ update: mockUpdate });

    const { queryClient, wrapper } = createTestContext();
    queryClient.setQueryData(userPlaylistsKey, [
      { id: playlistId, title: "Old Title", is_public: false, user_id: "user-1" },
    ]);
    queryClient.setQueryData(playlistDetailKey, {
      id: playlistId,
      title: "Old Title",
      is_public: false,
      user_id: "user-1",
    });
    const cancelSpy = jest.spyOn(queryClient, "cancelQueries");
    const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");

    const ui = render(
      <PlaylistOptionsPopover
        playlistId={playlistId}
        currentTitle="Old Title"
        isPublic={false}
      />,
      { wrapper }
    );

    openPopover(ui);
    fireEvent.click(ui.getByText("名前を変更"));
    fireEvent.change(ui.getByPlaceholderText("プレイリスト名"), {
      target: { value: "New Title" },
    });
    fireEvent.click(ui.getByText("保存"));

    await waitFor(() => {
      const list = queryClient.getQueryData<any[]>(userPlaylistsKey);
      const detail = queryClient.getQueryData<any>(playlistDetailKey);
      expect(list?.[0].title).toBe("New Title");
      expect(detail?.title).toBe("New Title");
    });

    // ルートキー ["playlists"] ではなく exact 指定の個別キーのみをキャンセルする
    expect(cancelSpy).toHaveBeenCalledWith({
      queryKey: userPlaylistsKey,
      exact: true,
    });
    expect(cancelSpy).toHaveBeenCalledWith({
      queryKey: playlistDetailKey,
      exact: true,
    });
    expect(cancelSpy).not.toHaveBeenCalledWith({
      queryKey: [CACHED_QUERIES.playlists],
    });

    resolveUpdate({ error: null });

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: userPlaylistsKey,
        exact: true,
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: playlistDetailKey,
        exact: true,
      });
      expect(toast.success).toHaveBeenCalledWith("プレイリスト名を更新しました");
      expect(mockPush).toHaveBeenCalledWith(
        `${ROUTES.PLAYLISTS_DETAIL(playlistId)}?title=${encodeURIComponent("New Title")}`
      );
    });
  });

  it("公開切替時にユーザー別一覧・詳細を更新し、成功時に公開一覧も無効化する", async () => {
    const mockEqUser = jest.fn().mockResolvedValue({ error: null });
    const mockEqId = jest.fn(() => ({ eq: mockEqUser }));
    const mockUpdate = jest.fn(() => ({ eq: mockEqId }));
    mockFrom.mockReturnValue({ update: mockUpdate });

    const { queryClient, wrapper } = createTestContext();
    queryClient.setQueryData(userPlaylistsKey, [
      { id: playlistId, title: "My Playlist", is_public: false, user_id: "user-1" },
    ]);
    queryClient.setQueryData(playlistDetailKey, {
      id: playlistId,
      title: "My Playlist",
      is_public: false,
      user_id: "user-1",
    });
    const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");

    const ui = render(
      <PlaylistOptionsPopover
        playlistId={playlistId}
        currentTitle="My Playlist"
        isPublic={false}
      />,
      { wrapper }
    );

    openPopover(ui);
    fireEvent.click(ui.getByText("公開する"));

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: userPlaylistsKey,
        exact: true,
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: playlistDetailKey,
        exact: true,
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: [CACHED_QUERIES.publicPlaylists],
      });
      expect(toast.success).toHaveBeenCalledWith("プレイリストを公開しました");
    });
  });

  it("削除時に playlist_songs の削除エラーが出たら失敗扱いにしてロールバックする", async () => {
    const initialList = [
      { id: playlistId, title: "My Playlist", is_public: false, user_id: "user-1" },
    ];
    const mockDeleteEqUser = jest
      .fn()
      .mockResolvedValue({ error: { message: "Delete songs failed" } });
    const mockDeleteEqPlaylist = jest.fn(() => ({ eq: mockDeleteEqUser }));
    const mockDelete = jest.fn(() => ({ eq: mockDeleteEqPlaylist }));
    mockFrom.mockReturnValue({ delete: mockDelete });

    const { queryClient, wrapper } = createTestContext();
    queryClient.setQueryData(userPlaylistsKey, initialList);

    const ui = render(
      <PlaylistOptionsPopover
        playlistId={playlistId}
        currentTitle="My Playlist"
        isPublic={false}
      />,
      { wrapper }
    );

    openPopover(ui);
    fireEvent.click(ui.getByText("削除"));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(ERROR_MESSAGES.PLAYLIST_DELETE_FAILED);
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(userPlaylistsKey)).toEqual(initialList);
  });

  it("削除時に playlists の削除エラーが出たら失敗扱いにしてロールバックする", async () => {
    const initialList = [
      { id: playlistId, title: "My Playlist", is_public: false, user_id: "user-1" },
    ];
    mockFrom
      .mockReturnValueOnce({
        delete: () => ({
          eq: () => ({ eq: jest.fn().mockResolvedValue({ error: null }) }),
        }),
      })
      .mockReturnValueOnce({
        delete: () => ({
          eq: () => ({
            eq: jest.fn().mockResolvedValue({ error: { message: "Delete playlist failed" } }),
          }),
        }),
      });

    const { queryClient, wrapper } = createTestContext();
    queryClient.setQueryData(userPlaylistsKey, initialList);

    const ui = render(
      <PlaylistOptionsPopover
        playlistId={playlistId}
        currentTitle="My Playlist"
        isPublic={false}
      />,
      { wrapper }
    );

    openPopover(ui);
    fireEvent.click(ui.getByText("削除"));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(ERROR_MESSAGES.PLAYLIST_DELETE_FAILED);
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(userPlaylistsKey)).toEqual(initialList);
  });
});
