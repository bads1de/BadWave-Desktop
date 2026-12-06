import { CHANNELS } from "../channels";
import { ipcMain } from "electron";
import {
  getMiniPlayerWindow,
  createMiniPlayer,
  closeMiniPlayer,
  sendToMainWindow,
} from "../lib/window-manager";
import { validateInput, miniPlayerStateSchema, miniPlayerControlSchema } from "../lib/ipc-validate";
import { getErrorMessage } from "../lib/error";

/**
 * ミニプレイヤー関連のIPCハンドラーをセットアップ
 */
export function setupMiniPlayerHandlers() {
  // ミニプレイヤーを開く
  ipcMain.handle(CHANNELS.MINI_PLAYER_OPEN, async () => {
    try {
      const existing = getMiniPlayerWindow();
      const wasOpen = Boolean(existing && !existing.isDestroyed());

      await createMiniPlayer();

      // 既存ウィンドウを再表示した場合のみ状態再送信をリクエスト
      // （新規作成時は mini-player.html の ready() が 1 回だけリクエストする）
      if (wasOpen) {
        sendToMainWindow(CHANNELS.MINI_PLAYER_REQUEST_STATE);
      }

      return { success: true };
    } catch (error) {
      console.error("ミニプレイヤーの作成に失敗:", error);
      return { success: false, error: getErrorMessage(error) };
    }
  });

  // ミニプレイヤーを閉じる
  ipcMain.handle(CHANNELS.MINI_PLAYER_CLOSE, () => {
    try {
      closeMiniPlayer();
      return { success: true };
    } catch (error) {
      console.error("ミニプレイヤーの終了に失敗:", error);
      return { success: false, error: getErrorMessage(error) };
    }
  });

  // ミニプレイヤーの状態を更新（メインウィンドウからミニプレイヤーに曲情報を送る）
  ipcMain.handle(
    CHANNELS.MINI_PLAYER_UPDATE_STATE,
    (_event, rawState: unknown) => {
      try {
        const state = validateInput(
          miniPlayerStateSchema,
          rawState,
          CHANNELS.MINI_PLAYER_UPDATE_STATE,
        );
        const miniPlayer = getMiniPlayerWindow();
        if (miniPlayer && !miniPlayer.isDestroyed()) {
          miniPlayer.webContents.send(CHANNELS.MINI_PLAYER_STATE_CHANGED, state);
        }
        return { success: true };
      } catch (error) {
        console.error("ミニプレイヤーの状態更新に失敗:", error);
        return { success: false, error: getErrorMessage(error) };
      }
    },
  );

  // ミニプレイヤーからの操作をメインウィンドウに転送
  ipcMain.handle(
    CHANNELS.MINI_PLAYER_CONTROL,
    (_event, rawAction: unknown) => {
      try {
        const action = validateInput(
          miniPlayerControlSchema,
          rawAction,
          CHANNELS.MINI_PLAYER_CONTROL,
        );
        if (sendToMainWindow(CHANNELS.MEDIA_CONTROL, action)) {
          return { success: true };
        }
        return { success: false, error: "Main window not available" };
      } catch (error) {
        console.error("メディアコントロールの転送に失敗:", error);
        return { success: false, error: getErrorMessage(error) };
      }
    },
  );

  // ミニプレイヤーが開いているか確認
  ipcMain.handle(CHANNELS.MINI_PLAYER_IS_OPEN, () => {
    const miniPlayer = getMiniPlayerWindow();
    return miniPlayer !== null && !miniPlayer.isDestroyed();
  });

  // ミニプレイヤーの準備完了通知
  ipcMain.handle(CHANNELS.MINI_PLAYER_READY, () => {
    try {
      sendToMainWindow(CHANNELS.MINI_PLAYER_REQUEST_STATE);
      return { success: true };
    } catch (error) {
      console.error("ミニプレイヤーの準備完了処理に失敗:", error);
      return { success: false, error: getErrorMessage(error) };
    }
  });
}
