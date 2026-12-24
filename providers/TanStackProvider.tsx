"use client";

import { useState, useEffect } from "react";
import {
  QueryClient,
  QueryClientProvider,
  defaultShouldDehydrateQuery,
} from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import { CACHE_CONFIG } from "@/constants";

// SQLite に永続化済みのデータや大容量・一時キャッシュは electron-store へ二重永続化しない
const NON_PERSISTED_QUERY_KEYS = new Set<string>([
  "songs",
  "likedSongs",
  "playlists",
  "localFiles",
  "savedLibraryInfo",
  "songUrl",
  "downloadFile",
  "media",
  "songById",
  "playlistSongStatus",
  "likeStatus",
]);
import { electronAPI } from "@/libs/electron/index";
import {
  setupOnlineManager,
  setupFocusManager,
  setupMutationResume,
} from "@/libs/queryOnlineManager";

interface Props {
  children: React.ReactNode;
}

// 一度だけ実行するフラグ
let isManagersSetup = false;

const TanStackProvider = ({ children }: Props) => {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: CACHE_CONFIG.staleTime,
            gcTime: CACHE_CONFIG.gcTime,
            retry: false,
            refetchOnWindowFocus: false,
            // オフライン時はキャッシュから取得、失敗時は pause
            networkMode: "offlineFirst",
          },
          mutations: {
            // オフライン時は mutation を pause し、オンライン復帰時に再開
            networkMode: "offlineFirst",
          },
        },
      })
  );

  const [persister] = useState(() => {
    if (typeof window === "undefined") return null;

    // Electron Store (または web fallback) を使用した非同期パーシスター
    return createAsyncStoragePersister({
      storage: {
        getItem: async (key) => {
          const result = await electronAPI.store.get(key);
          if (result === null || result === undefined) {
            return null;
          }
          return typeof result === "string" ? result : JSON.stringify(result);
        },
        setItem: async (key, value) => {
          await electronAPI.store.set(key, value);
        },
        removeItem: async (key) => {
          await electronAPI.store.set(key, null);
        },
      },
      key: "BADWAVE_QUERY_CACHE",
    });
  });

  // onlineManager と focusManager のセットアップ
  useEffect(() => {
    if (!isManagersSetup) {
      isManagersSetup = true;
      setupOnlineManager();
      setupFocusManager();
    }

    const unsubscribe = setupMutationResume(queryClient);

    return () => {
      unsubscribe();
    };
  }, [queryClient]);

  if (!persister) {
    return (
      <QueryClientProvider client={queryClient}>
        {children}
      </QueryClientProvider>
    );
  }

  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister,
        dehydrateOptions: {
          shouldDehydrateQuery: (query) => {
            if (!defaultShouldDehydrateQuery(query)) return false;
            const rootKey = String(query.queryKey[0] ?? "");
            return !NON_PERSISTED_QUERY_KEYS.has(rootKey);
          },
        },
      }}
    >
      {children}
    </PersistQueryClientProvider>
  );
};

export default TanStackProvider;
