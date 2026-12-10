"use client";

import { onlineManager, focusManager } from "@tanstack/react-query";
import { CHANNELS } from "@/electron/channels";
import { electronAPI } from "@/libs/electron/index";

let isNetworkStatusInitialized = false;
let initStatusPromise: Promise<void> | null = null;
let wasOfflineFlag = false;
let unsubscribeOnlineTracking: (() => void) | null = null;
const metaListeners = new Set<() => void>();

function notifyMetaListeners(): void {
  metaListeners.forEach((listener) => listener());
}

export function subscribeNetworkMeta(listener: () => void): () => void {
  metaListeners.add(listener);
  return () => {
    metaListeners.delete(listener);
  };
}

export function getIsInitializedSnapshot(): boolean {
  return isNetworkStatusInitialized;
}

export function getWasOfflineSnapshot(): boolean {
  return wasOfflineFlag;
}

export function markNetworkStatusInitialized(): void {
  if (!isNetworkStatusInitialized) {
    isNetworkStatusInitialized = true;
    notifyMetaListeners();
  }
}

export function ensureNetworkStatusInitialized(): void {
  if (typeof window === "undefined") return;

  if (!unsubscribeOnlineTracking) {
    if (!onlineManager.isOnline() && !wasOfflineFlag) {
      wasOfflineFlag = true;
    }
    unsubscribeOnlineTracking = onlineManager.subscribe((isOnline) => {
      if (!isOnline && !wasOfflineFlag) {
        wasOfflineFlag = true;
        notifyMetaListeners();
      }
    });
  }

  if (isNetworkStatusInitialized || initStatusPromise) return;

  if (electronAPI.isElectron()) {
    initStatusPromise = electronAPI.dev
      .getOfflineSimulationStatus()
      .then(() => {
        markNetworkStatusInitialized();
      })
      .catch(() => {
        markNetworkStatusInitialized();
      });
  } else {
    markNetworkStatusInitialized();
  }
}

export function __resetNetworkStatusForTest(): void {
  isNetworkStatusInitialized = false;
  initStatusPromise = null;
  wasOfflineFlag = false;
  metaListeners.clear();
  unsubscribeOnlineTracking?.();
  unsubscribeOnlineTracking = null;
}

/**
 * TanStack Query の onlineManager を設定
 *
 * このモジュールは一度だけインポートされ、Electron の IPC イベントと
 * ブラウザのオンライン/オフラインイベントを onlineManager に連携します。
 *
 * これにより、各クエリで手動で `enabled: isOnline` を設定する必要がなくなります。
 */
export function setupOnlineManager(): void {
  // SSR 環境では実行しない
  if (typeof window === "undefined") return;

  onlineManager.setEventListener((setOnline) => {
    // ブラウザのオンライン/オフラインイベント
    const handleOnline = () => {
      // Electron の場合はシミュレーション状態も確認
      if (electronAPI.isElectron()) {
        electronAPI.dev
          .getOfflineSimulationStatus()
          .then(({ isOffline }) => {
            setOnline(!isOffline);
          })
          .catch(() => {});
      } else {
        setOnline(true);
      }
    };

    const handleOffline = () => {
      setOnline(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    // Electron の場合: シミュレーション状態変更イベントをリッスン
    let unsubscribeIpc: (() => void) | undefined;

    if (electronAPI.isElectron()) {
      // 初期状態を取得
      electronAPI.dev
        .getOfflineSimulationStatus()
        .then(({ isOffline }) => {
          setOnline(!isOffline && navigator.onLine);
          markNetworkStatusInitialized();
        })
        .catch(() => {
          markNetworkStatusInitialized();
        });

      // IPC イベントをリッスン
      unsubscribeIpc = window.electron?.ipc?.on(
        CHANNELS.OFFLINE_SIMULATION_CHANGED,
        (isSimulatingOffline: boolean) => {
          if (isSimulatingOffline) {
            setOnline(false);
          } else {
            // シミュレーション解除時は実際のネットワーク状態を確認
            setOnline(navigator.onLine);
          }
        }
      );
    }

    // クリーンアップ関数
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      unsubscribeIpc?.();
    };
  });
}

/**
 * TanStack Query の focusManager を設定
 *
 * Electron 環境では標準の window focus イベントが正しく動作しない場合があるため、
 * visibilitychange イベントを使用します。
 */
export function setupFocusManager(): void {
  // SSR 環境では実行しない
  if (typeof window === "undefined") return;

  // Electron 環境の場合のみカスタム focusManager を設定
  if (electronAPI.isElectron()) {
    focusManager.setEventListener((handleFocus) => {
      const onVisibilityChange = () => {
        handleFocus(document.visibilityState === "visible");
      };

      document.addEventListener("visibilitychange", onVisibilityChange);

      return () => {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      };
    });
  }
}

/**
 * オンライン復帰時に paused mutations を再開するためのセットアップ
 *
 * @param queryClient - QueryClient インスタンス
 */
export function setupMutationResume(
  queryClient: import("@tanstack/react-query").QueryClient
): () => void {
  const unsubscribe = onlineManager.subscribe((isOnline) => {
    if (!isOnline) return;

    const hasPausedMutations = queryClient
      .getMutationCache()
      .getAll()
      .some((mutation) => mutation.state.isPaused);
    if (!hasPausedMutations) return;

    // オンライン復帰時に paused mutations を再開
    void queryClient.resumePausedMutations();
  });

  return unsubscribe;
}
