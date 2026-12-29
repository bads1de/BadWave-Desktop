"use client";

import * as React from "react";
import { useState } from "react";
import { MoreHorizontal, Edit2, Trash2, Globe2, Lock } from "lucide-react";
import { createClient } from "@/libs/supabase/client";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useUser } from "@/hooks/auth/useUser";
import { CACHED_QUERIES, ROUTES, TABLES } from "@/constants";
import { Playlist } from "@/types";
import { ERROR_MESSAGES } from "@/constants/errorMessages";
import {
  applyOptimisticUpdate,
  rollbackOptimisticUpdate,
} from "@/libs/query/optimistic";

interface PlaylistOptionsPopoverProps {
  playlistId: string;
  currentTitle: string;
  isPublic: boolean;
}

const PlaylistOptionsPopover: React.FC<PlaylistOptionsPopoverProps> = ({
  playlistId,
  currentTitle,
  isPublic,
}) => {
  const [newTitle, setNewTitle] = useState(currentTitle);
  const [isEditing, setIsEditing] = useState(false);
  const router = useRouter();
  const supabase = createClient();
  const { user } = useUser();
  const queryClient = useQueryClient();
  const userPlaylistsKey = [
    CACHED_QUERIES.playlists,
    "user",
    user?.id,
  ] as const;
  const playlistDetailKey = [CACHED_QUERIES.playlists, playlistId] as const;

  const updatePlaylistMutation = useMutation({
    mutationFn: async () => {
      if (!user) {
        throw new Error("Unauthorized");
      }

      const { error } = await supabase
        .from(TABLES.PLAYLISTS)
        .update({ title: newTitle })
        .eq("id", playlistId)
        .eq("user_id", user.id);

      if (error) {
        throw error;
      }

      return { newTitle };
    },
    onMutate: async () => {
      const [listContext, detailContext] = await Promise.all([
        applyOptimisticUpdate<Playlist[]>(
          queryClient,
          userPlaylistsKey,
          (old) =>
            (old || []).map((p) =>
              p.id === playlistId ? { ...p, title: newTitle } : p,
            ),
        ),
        applyOptimisticUpdate<Playlist | undefined>(
          queryClient,
          playlistDetailKey,
          (old) => (old ? { ...old, title: newTitle } : old),
        ),
      ]);
      return { listContext, detailContext };
    },
    onSuccess: ({ newTitle }) => {
      queryClient.invalidateQueries({ queryKey: userPlaylistsKey, exact: true });
      queryClient.invalidateQueries({ queryKey: playlistDetailKey, exact: true });
      toast.success("プレイリスト名を更新しました");
      router.push(
        `${ROUTES.PLAYLISTS_DETAIL(playlistId)}?title=${encodeURIComponent(newTitle)}`
      );
      setIsEditing(false);
    },
    onError: (_error, _variables, context) => {
      rollbackOptimisticUpdate(queryClient, userPlaylistsKey, context?.listContext);
      rollbackOptimisticUpdate(queryClient, playlistDetailKey, context?.detailContext);
      toast.error(ERROR_MESSAGES.PLAYLIST_UPDATE_FAILED);
    },
  });

  const togglePublicMutation = useMutation({
    mutationFn: async () => {
      if (!user) {
        throw new Error("Unauthorized");
      }

      const { error } = await supabase
        .from(TABLES.PLAYLISTS)
        .update({ is_public: !isPublic })
        .eq("id", playlistId)
        .eq("user_id", user.id);

      if (error) {
        throw error;
      }
      return { isPublic: !isPublic };
    },
    onMutate: async () => {
      const [listContext, detailContext] = await Promise.all([
        applyOptimisticUpdate<Playlist[]>(
          queryClient,
          userPlaylistsKey,
          (old) =>
            (old || []).map((p) =>
              p.id === playlistId ? { ...p, is_public: !isPublic } : p,
            ),
        ),
        applyOptimisticUpdate<Playlist | undefined>(
          queryClient,
          playlistDetailKey,
          (old) => (old ? { ...old, is_public: !isPublic } : old),
        ),
      ]);
      return { listContext, detailContext };
    },
    onSuccess: ({ isPublic }) => {
      queryClient.invalidateQueries({ queryKey: userPlaylistsKey, exact: true });
      queryClient.invalidateQueries({ queryKey: playlistDetailKey, exact: true });
      queryClient.invalidateQueries({
        queryKey: [CACHED_QUERIES.publicPlaylists],
      });
      toast.success(
        isPublic
          ? "プレイリストを公開しました"
          : "プレイリストを非公開にしました"
      );
      router.refresh();
    },
    onError: (_error, _variables, context) => {
      rollbackOptimisticUpdate(queryClient, userPlaylistsKey, context?.listContext);
      rollbackOptimisticUpdate(queryClient, playlistDetailKey, context?.detailContext);
      toast.error(ERROR_MESSAGES.PLAYLIST_VISIBILITY_UPDATE_FAILED);
    },
  });

  const deletePlaylistMutation = useMutation({
    mutationFn: async () => {
      if (!user) {
        throw new Error("Unauthorized");
      }

      const { error: songsError } = await supabase
        .from(TABLES.PLAYLIST_SONGS)
        .delete()
        .eq("playlist_id", playlistId)
        .eq("user_id", user.id);

      if (songsError) {
        throw songsError;
      }

      const { error: playlistError } = await supabase
        .from(TABLES.PLAYLISTS)
        .delete()
        .eq("id", playlistId)
        .eq("user_id", user.id);

      if (playlistError) {
        throw playlistError;
      }
    },
    onMutate: async () => {
      const [listContext, detailContext] = await Promise.all([
        applyOptimisticUpdate<Playlist[]>(
          queryClient,
          userPlaylistsKey,
          (old) => (old || []).filter((p) => p.id !== playlistId),
        ),
        applyOptimisticUpdate<Playlist | null | undefined>(
          queryClient,
          playlistDetailKey,
          () => null,
        ),
      ]);
      return { listContext, detailContext };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: userPlaylistsKey, exact: true });
      queryClient.removeQueries({ queryKey: playlistDetailKey, exact: true });
      queryClient.invalidateQueries({
        queryKey: [CACHED_QUERIES.publicPlaylists],
      });
      toast.success("プレイリストを削除しました");
      router.push(ROUTES.PLAYLISTS);
      router.refresh();
    },
    onError: (_error, _variables, context) => {
      rollbackOptimisticUpdate(queryClient, userPlaylistsKey, context?.listContext);
      rollbackOptimisticUpdate(queryClient, playlistDetailKey, context?.detailContext);
      toast.error(ERROR_MESSAGES.PLAYLIST_DELETE_FAILED);
    },
  });

  const handleTitleUpdate = () => {
    updatePlaylistMutation.mutate();
  };

  const handleTogglePublic = () => {
    togglePublicMutation.mutate();
  };

  const handleDeletePlaylist = () => {
    deletePlaylistMutation.mutate();
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          className="text-neutral-400 cursor-pointer hover:text-white transition"
          aria-label="More Options"
        >
          <MoreHorizontal size={20} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="left"
        className="w-48 p-0 bg-neutral-800 border-neutral-700"
      >
        <div className="flex flex-col text-sm">
          <div className="px-3 py-2">
            {isEditing ? (
              <div className="flex flex-col gap-2">
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="w-full px-2 py-1 bg-neutral-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-theme-500"
                  placeholder="プレイリスト名"
                  disabled={updatePlaylistMutation.isPending}
                />
                <div className="flex justify-end gap-2">
                  <button
                    onClick={() => setIsEditing(false)}
                    className="px-2 py-1 text-xs text-neutral-400 hover:text-white transition"
                    disabled={updatePlaylistMutation.isPending}
                  >
                    キャンセル
                  </button>
                  <button
                    onClick={handleTitleUpdate}
                    className="px-2 py-1 text-xs bg-theme-500 text-white rounded hover:bg-theme-600 transition"
                    disabled={updatePlaylistMutation.isPending}
                  >
                    保存
                  </button>
                </div>
              </div>
            ) : (
              <button
                className="w-full flex items-center text-neutral-400 cursor-pointer hover:text-white hover:filter hover:drop-shadow-[0_0_8px_rgba(255,255,255,0.8)] transition-all duration-300"
                onClick={() => setIsEditing(true)}
              >
                <Edit2 size={16} className="mr-2" />
                名前を変更
              </button>
            )}
          </div>
          <div className="px-3 py-2 border-t border-neutral-700">
            <button
              className="w-full flex items-center text-neutral-400 cursor-pointer hover:text-white hover:filter hover:drop-shadow-[0_0_8px_rgba(255,255,255,0.8)] transition-all duration-300"
              onClick={handleTogglePublic}
              disabled={togglePublicMutation.isPending}
            >
              {isPublic ? (
                <>
                  <Lock size={16} className="mr-2" />
                  非公開にする
                </>
              ) : (
                <>
                  <Globe2 size={16} className="mr-2" />
                  公開する
                </>
              )}
            </button>
          </div>
          <div className="px-3 py-2 border-t border-neutral-700">
            <button
              className="w-full flex items-center text-neutral-400 cursor-pointer hover:text-red-500 hover:filter hover:drop-shadow-[0_0_8px_rgba(255,0,0,0.8)] transition-all duration-300"
              onClick={handleDeletePlaylist}
              disabled={deletePlaylistMutation.isPending}
            >
              <Trash2 size={16} className="mr-2" />
              削除
            </button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
};

export default PlaylistOptionsPopover;
