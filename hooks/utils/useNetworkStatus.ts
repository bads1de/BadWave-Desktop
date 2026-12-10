"use client";

import { useEffect, useSyncExternalStore } from "react";
import { onlineManager } from "@tanstack/react-query";
import {
  subscribeNetworkMeta,
  getIsInitializedSnapshot,
  getWasOfflineSnapshot,
  ensureNetworkStatusInitialized,
  __resetNetworkStatusForTest,
} from "@/libs/queryOnlineManager";

export { __resetNetworkStatusForTest };

export interface NetworkStatus {
  /** 現在オンラインかどうか (onlineManager と同期) */
  isOnline: boolean;
  /** セッション中に一度でもオフラインになったか */
  wasOffline: boolean;
  /** 初期化が完了したかどうか */
  isInitialized: boolean;
}

/**
 * onlineManager の状態を購読する関数
 */
function subscribeToOnlineManager(callback: () => void): () => void {
  return onlineManager.subscribe(callback);
}

/**
 * onlineManager から現在のオンライン状態を取得
 */
function getOnlineSnapshot(): boolean {
  return onlineManager.isOnline();
}

/**
 * SSR用のスナップショット
 */
function getServerSnapshot(): boolean {
  return true; // SSR時はオンラインとみなす
}

function getFalseSnapshot(): boolean {
  return false;
}

/**
 * ネットワーク接続状態を監視するカスタムフック
 *
 * TanStack Query の onlineManager と同期されています。
 * 初期化とオフライン履歴はモジュールシングルトンで共有し、重複 IPC を防ぎます。
 */
export function useNetworkStatus(): NetworkStatus {
  useEffect(() => {
    ensureNetworkStatusInitialized();
  }, []);

  const isOnline = useSyncExternalStore(
    subscribeToOnlineManager,
    getOnlineSnapshot,
    getServerSnapshot
  );

  const isInitialized = useSyncExternalStore(
    subscribeNetworkMeta,
    getIsInitializedSnapshot,
    getFalseSnapshot
  );

  const wasOffline = useSyncExternalStore(
    subscribeNetworkMeta,
    getWasOfflineSnapshot,
    getFalseSnapshot
  );

  return {
    isOnline,
    wasOffline,
    isInitialized,
  };
}
