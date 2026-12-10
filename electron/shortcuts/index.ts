import { app, BrowserWindow } from "electron";
import { getMainWindow } from "../lib/window-manager";
import { debugLog } from "../utils";
import { applyOfflineSimulation, getIsSimulatingOffline } from "../ipc/settings";

/**
 * 開発用ショートカットキーのセットアップ（開発環境かつ対象ウィンドウフォーカス時のみ）
 */
export function setupDevShortcuts(win?: BrowserWindow | null) {
  if (app?.isPackaged) return;

  const targetWin = win ?? getMainWindow();
  if (!targetWin || targetWin.isDestroyed()) return;

  targetWin.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    if (!(input.control || input.meta) || !input.shift) return;

    const key = input.key.toLowerCase();

    // Ctrl+Shift+O: オフラインモードのトグル
    if (key === "o") {
      event.preventDefault();
      const newState = !getIsSimulatingOffline();

      applyOfflineSimulation(newState);

      debugLog(
        `[Shortcut] Offline simulation: ${newState ? "ON" : "OFF"} (Ctrl+Shift+O)`
      );
    } else if (key === "i") {
      // Ctrl+Shift+I: DevToolsを開く
      event.preventDefault();
      targetWin.webContents.openDevTools();
    }
  });

  debugLog("Ctrl+Shift+I = Open DevTools, Ctrl+Shift+O = Toggle Offline Mode");
}
