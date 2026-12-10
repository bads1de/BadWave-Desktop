import { CHANNELS } from "../channels";
import { app, ipcMain, session } from "electron";
import { z } from "zod";
import store from "../lib/store";
import { debugLog } from "../utils";
import { sendToMainWindow } from "../lib/window-manager";
import {
  validateInput,
  storeKeySchema,
  storeValueSchema,
} from "../lib/ipc-validate";

const booleanSchema = z.boolean();

// オフラインシミュレーション状態を追跡（外部からアクセス可能）
let isSimulatingOffline = false;

export function getIsSimulatingOffline() {
  return isSimulatingOffline;
}

export function setIsSimulatingOffline(value: boolean) {
  isSimulatingOffline = value;
}

/**
 * オフライン状態を更新し、ネットワークエミュレーションに反映する
 */
export function applyOfflineSimulation(offline: boolean) {
  isSimulatingOffline = offline;
  session.defaultSession.enableNetworkEmulation({ offline });
  const filter = { urls: ["*://*/*"] };
  if (session.defaultSession?.webRequest?.onBeforeRequest) {
    if (offline) {
      session.defaultSession.webRequest.onBeforeRequest(
        filter,
        (details, callback) => {
          if (
            details.url.includes("localhost") ||
            details.url.includes("127.0.0.1")
          ) {
            callback({ cancel: false });
          } else {
            callback({ cancel: true });
          }
        },
      );
    } else {
      session.defaultSession.webRequest.onBeforeRequest(filter, null);
    }
  }
  sendToMainWindow(CHANNELS.OFFLINE_SIMULATION_CHANGED, offline);
  debugLog(`[Debug] Offline simulation: ${offline ? "ON" : "OFF"}`);
}

export function setupSettingsHandlers() {
  // アプリケーション設定の取得
  ipcMain.handle(CHANNELS.GET_STORE_VALUE, (_, rawKey: string) => {
    // キーインジェクション対策: 許可された文字種のみ
    const key = validateInput(storeKeySchema, rawKey, CHANNELS.GET_STORE_VALUE);
    return store.get(key);
  });

  // アプリケーション設定の保存
  ipcMain.handle(
    CHANNELS.SET_STORE_VALUE,
    (_, rawKey: string, rawValue: unknown) => {
      const key = validateInput(storeKeySchema, rawKey, "set-store-value:key");
      const value = validateInput(storeValueSchema, rawValue, "set-store-value:value");
      store.set(key, value);
      return true;
    },
  );

  // オフラインモードのシミュレーションを切り替え（開発用のみ）
  ipcMain.handle(CHANNELS.TOGGLE_OFFLINE_SIMULATION, async () => {
    if (app?.isPackaged) {
      return { isOffline: false };
    }
    applyOfflineSimulation(!isSimulatingOffline);
    return { isOffline: isSimulatingOffline };
  });

  // 現在のオフラインシミュレーション状態を取得
  ipcMain.handle(CHANNELS.GET_OFFLINE_SIMULATION_STATUS, () => {
    if (app?.isPackaged) {
      return { isOffline: false };
    }
    return { isOffline: isSimulatingOffline };
  });

  // オフラインシミュレーションを設定（開発用のみ）
  ipcMain.handle(CHANNELS.SET_OFFLINE_SIMULATION, async (_, rawOffline: unknown) => {
    if (app?.isPackaged) {
      return { isOffline: false };
    }
    const offline = validateInput(booleanSchema, rawOffline, CHANNELS.SET_OFFLINE_SIMULATION);
    applyOfflineSimulation(offline);
    return { isOffline: isSimulatingOffline };
  });
}
