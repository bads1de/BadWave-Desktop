/**
 * @jest-environment jsdom
 */
import React from "react";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import useCreatePlaylistMutation from "@/hooks/mutations/useCreatePlaylistMutation";
import { CACHED_QUERIES } from "@/constants";
import toast from "react-hot-toast";
import { useRouter } from "next/navigation";

// モック
const mockFrom = jest.fn();
jest.mock("@/libs/supabase/client", () => ({
  createClient: () => ({
    from: mockFrom,
  }),
}));

const mockUserDetails = { id: "user-1", full_name: "Test User" };
jest.mock("@/hooks/auth/useUser", () => ({
  useUser: () => ({ userDetails: mockUserDetails }),
}));

jest.mock("react-hot-toast");
jest.mock("next/navigation", () => ({
  useRouter: jest.fn(),
}));

const createTestContext = () => {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  return {
    queryClient,
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  };
};

const createWrapper = () => createTestContext().wrapper;

describe("useCreatePlaylistMutation", () => {
  const mockOnClose = jest.fn();
  const mockRefresh = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (useRouter as jest.Mock).mockReturnValue({
      refresh: mockRefresh,
    });
  });

  it("プレイリストを正常に作成する", async () => {
    const mockInsert = jest.fn().mockResolvedValue({ error: null });
    mockFrom.mockReturnValue({ insert: mockInsert });

    const { result } = renderHook(() => useCreatePlaylistMutation({ onClose: mockOnClose }), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      await result.current.mutateAsync({ title: "New Playlist" });
    });

    expect(mockInsert).toHaveBeenCalledWith({
      user_id: "user-1",
      user_name: "Test User",
      title: "New Playlist",
      is_public: false,
    });
    expect(toast.success).toHaveBeenCalledWith("プレイリストを作成しました");
    expect(mockRefresh).toHaveBeenCalled();
    expect(mockOnClose).toHaveBeenCalled();
  });

  it("タイトルが空の場合はエラーを投げる", async () => {
    const { result } = renderHook(() => useCreatePlaylistMutation({ onClose: mockOnClose }), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      try {
        await result.current.mutateAsync({ title: "" });
      } catch (e) {
        // Expected
      }
    });

    expect(toast.error).toHaveBeenCalledWith("タイトルを入力してください");
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("Supabaseでエラーが発生した場合はトーストを表示する", async () => {
    const mockInsert = jest.fn().mockResolvedValue({ error: { message: "Database Error" } });
    mockFrom.mockReturnValue({ insert: mockInsert });

    const { result } = renderHook(() => useCreatePlaylistMutation({ onClose: mockOnClose }), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      try {
        await result.current.mutateAsync({ title: "Error Playlist" });
      } catch (e) {
        // Expected
      }
    });

    expect(toast.error).toHaveBeenCalledWith("Database Error");
    expect(mockOnClose).not.toHaveBeenCalled();
  });

  it("ユーザー別プレイリストキーで楽観更新・無効化・ロールバックを行う", async () => {
    const userKey = [CACHED_QUERIES.playlists, "user", "user-1"] as const;
    const initialPlaylists = [{ id: "pl-1", title: "Existing", user_id: "user-1" }];

    // 1. 楽観更新 + 成功時の無効化
    let resolveInsert!: (val: { error: null }) => void;
    mockFrom.mockReturnValue({
      insert: jest.fn(
        () =>
          new Promise((resolve) => {
            resolveInsert = resolve;
          })
      ),
    });

    const { queryClient, wrapper } = createTestContext();
    queryClient.setQueryData(userKey, initialPlaylists);
    const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(
      () => useCreatePlaylistMutation({ onClose: mockOnClose }),
      { wrapper }
    );

    let promise!: Promise<unknown>;
    act(() => {
      promise = result.current.mutateAsync({ title: "Optimistic Playlist" });
    });

    await waitFor(() => {
      const cached = queryClient.getQueryData<any[]>(userKey);
      expect(cached).toHaveLength(2);
      expect(cached?.[1]).toMatchObject({ title: "Optimistic Playlist", user_id: "user-1" });
    });

    await act(async () => {
      resolveInsert({ error: null });
      await promise;
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: userKey });

    // 2. エラー時のロールバック
    mockFrom.mockReturnValue({
      insert: jest.fn().mockResolvedValue({ error: { message: "Insert failed" } }),
    });
    queryClient.setQueryData(userKey, initialPlaylists);

    await act(async () => {
      await result.current.mutateAsync({ title: "Rollback Playlist" }).catch(() => {});
    });

    expect(queryClient.getQueryData(userKey)).toEqual(initialPlaylists);
  });
});
