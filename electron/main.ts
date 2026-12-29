import { app, BrowserWindow, globalShortcut, session, shell } from "electron";
import { loadEnvVariables, debugLog } from "./utils";
import { closeDb } from "./db/client";

// モジュールのインポート
import { registerProtocolHandlers, registerSchemes } from "./lib/protocol";
import { setupR2CorsHeaders } from "./lib/cors";
import { isNavigationAllowed } from "./lib/navigation";
import { createMainWindow } from "./lib/window-manager";
import { startNextServer } from "./lib/server";
import { setupTray, destroyTray } from "./lib/tray";
import { startOAuthServer, stopOAuthServer } from "./lib/oauth-server";

// カスタムプロトコルのスキームを登録（app ready前に必須）
registerSchemes();

// IPCハンドラーのインポート
import { setupOfflineDownloadHandlers } from "./ipc/offline";
import { setupSettingsHandlers } from "./ipc/settings";
import { setupWindowHandlers } from "./ipc/window";
import { setupDialogHandlers } from "./ipc/dialog";
import { setupLibraryHandlers, flushPendingLibrarySaves } from "./ipc/library";
import { setupDownloadHandlers as setupSystemDownloadHandlers } from "./ipc/download";
import { setupSyncHandlers } from "./ipc/sync";
import { setupQueryHandlers } from "./ipc/queries";
import { setupMutationHandlers } from "./ipc/mutations";
import { setupAuthHandlers } from "./ipc/auth";
import { setupDiscordHandlers } from "./ipc/discord";
import {
  setupTranscriptionHandlers,
  cleanupTranscriptionProcesses,
} from "./ipc/transcribe";
import {
  setupVisualizerHandlers,
  cleanupVisualizerProcesses,
} from "./ipc/visualizer";
import { setupMiniPlayerHandlers } from "./ipc/mini-player";
import { setupDevShortcuts } from "./shortcuts";
import { setupThumbBarHandlers } from "./lib/thumbbar";
import { runMigrations } from "./db/migrate";

// 環境変数を読み込む
loadEnvVariables();

// プラットフォーム判定
const isMac = process.platform === "darwin";

// IPC通信のセットアップ
function setupIPC() {
  // 設定ハンドラーのセットアップ
  setupSettingsHandlers();

  // ウィンドウ制御ハンドラーのセットアップ
  setupWindowHandlers();

  // ダイアログハンドラーのセットアップ
  setupDialogHandlers();

  // ライブラリハンドラーのセットアップ
  setupLibraryHandlers();

  // システムダウンロードハンドラーのセットアップ
  setupSystemDownloadHandlers();

  // オフラインダウンロードハンドラーのセットアップ
  setupOfflineDownloadHandlers();

  // キャッシュハンドラーのセットアップ（オフラインライブラリ表示用）
  setupSyncHandlers();
  setupQueryHandlers();
  setupMutationHandlers();

  // 認証キャッシュハンドラーのセットアップ
  setupAuthHandlers();

  // Discord RPCハンドラーのセットアップ
  setupDiscordHandlers();

  // トランスクライブ関連ハンドラーのセットアップ
  setupTranscriptionHandlers();

  // ミニプレイヤーハンドラーのセットアップ
  setupMiniPlayerHandlers();

  // ビジュアライザー動画ハンドラーのセットアップ
  setupVisualizerHandlers();

  // サムネイルツールバー（タスクバー再生コントロール）ハンドラーのセットアップ
  setupThumbBarHandlers();
}

// すべてのWebContentsに対するグローバルセキュリティ制約
app.on("web-contents-created", (event, contents) => {
  // 予期しないページ遷移（ナビゲーション）を制限する
    contents.on("will-navigate", (navigateEvent, navigationUrl) => {
      if (!isNavigationAllowed(navigationUrl)) {
        debugLog(`Blocked navigation attempt to: ${navigationUrl}`);
        navigateEvent.preventDefault();
      }
    });

  // 安全な外部リンクのみをデフォルトブラウザで開くようにする
  contents.setWindowOpenHandler(({ url: openUrl }) => {
    try {
      const parsed = new URL(openUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        shell.openExternal(openUrl).catch((err) => {
          console.error(`Failed to open external URL: ${openUrl}`, err);
        });
      } else {
        debugLog(`Blocked opening external URL with insecure scheme: ${openUrl}`);
      }
    } catch (err) {
      console.error(`Invalid URL in setWindowOpenHandler: ${openUrl}`, err);
    }
    return { action: "deny" };
  });
});

// アプリケーションの準備完了時の処理
app.on("ready", async () => {
  const isDev = !app.isPackaged;
  if (!isDev) {
    // 本番モードではマイグレーション・IPC 登録と並列で Next.js Standalone サーバーを先行起動する
    void startNextServer().catch((err) => {
      debugLog("Standaloneサーバー先行起動エラー:", err);
    });
  }
  await runMigrations();
  registerProtocolHandlers();
  setupIPC();

  // OAuthコールバック用のHTTPサーバーを起動
  startOAuthServer();

  // 外部リソース（R2ストレージなど）のCORSヘッダーを強制追加
  // 本番ではNext.jsが動的ポート（13000など）で起動するため、
  // Cloudflare R2のCORSポリシーにブロックされる問題を回避する
  setupR2CorsHeaders(session.defaultSession);


  debugLog(
    `isDev = ${isDev} process.env.NODE_ENV = ${process.env.NODE_ENV} app.isPackaged = ${app.isPackaged}`
  );

  if (isDev) {
    debugLog("開発モードで起動しています");
    debugLog("ローカル開発サーバー(http://localhost:3000)に接続を試みます...");
  } else {
    debugLog("本番モードで起動しています");
  }
  const mainWindow = await createMainWindow();

  setupTray();
  if (isDev) {
    setupDevShortcuts(mainWindow);
  }
});

// すべてのウィンドウが閉じられたときの処理
app.on("window-all-closed", () => {
  if (!isMac) {
    destroyTray();
    app.quit();
  }
});

// アプリケーションがアクティブ化されたときの処理（macOS）
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createMainWindow();
  }
});

// アプリケーション終了時にショートカットを解除
app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  stopOAuthServer();
  cleanupTranscriptionProcesses();
  cleanupVisualizerProcesses();
  flushPendingLibrarySaves();
  try {
    closeDb();
  } catch (err) {
    debugLog("SQLite close error:", err);
  }
});
