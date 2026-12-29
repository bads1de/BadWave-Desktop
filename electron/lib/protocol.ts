import { CHANNELS } from "../channels";
import { app, protocol } from "electron";
import * as path from "path";
import { ELECTRON_STORE_KEYS } from "../constants";
import store from "./store";
import {
  isFileAllowed,
  isPathInsideAllowedDirectories,
  isPathInsideDirectory,
} from "./allowed-directories";
import { serveLocalFile } from "./local-file-handler";
import { sendToMainWindow } from "./window-manager";

/**
 * badwave:// プロトコルで配信を許可する正当パスかどうかを判定する。
 * - offline_storage 配下
 * - ビジュアライザーの previews 配下
 * - セッション中にダイアログ選択されたディレクトリ配下
 * - 再起動直後の保存済みライブラリディレクトリ配下
 * - VISUALIZER_SELECT_IMAGE でユーザーが選択した単一画像
 */
export function isAllowedBadwaveFilePath(filePath: string): boolean {
  if (isFileAllowed(filePath) || isPathInsideAllowedDirectories(filePath)) {
    return true;
  }

  try {
    const offlineDir = path.join(app.getPath("userData"), "offline_storage");
    if (isPathInsideDirectory(filePath, offlineDir)) {
      return true;
    }
  } catch {
    // app path 未初期化時はスキップ
  }

  try {
    const previewDir = path.join(
      app.getPath("temp"),
      "badwave-visualizer",
      "previews",
    );
    if (isPathInsideDirectory(filePath, previewDir)) {
      return true;
    }
  } catch {
    // app path 未初期化時はスキップ
  }

  try {
    const savedLibrary = store.get(ELECTRON_STORE_KEYS.MUSIC_LIBRARY) as
      | { directoryPath?: unknown }
      | undefined;
    if (
      typeof savedLibrary?.directoryPath === "string" &&
      savedLibrary.directoryPath.length > 0 &&
      isPathInsideDirectory(filePath, savedLibrary.directoryPath)
    ) {
      return true;
    }
  } catch {
    // store 読込失敗時は許可しない
  }

  return false;
}

// カスタムプロトコルのスキームを登録（app ready前に呼び出す必要あり）
export function registerSchemes() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: "badwave",
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        bypassCSP: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}

// プロトコルハンドラーの登録
export function registerProtocolHandlers() {
  registerBadwaveProtocol();
}

// badwaveプロトコルのハンドラーを登録
function registerBadwaveProtocol() {
  protocol.handle("badwave", async (request) => {
    const urlObj = new URL(request.url);

    // 認証コールバック
    if (urlObj.pathname === "/auth/callback") {
      return handleAuthCallback(urlObj);
    }

    // ローカルファイルへのアクセス
    if (urlObj.hostname === "file") {
      return await serveLocalFile(request, urlObj, {
        isPathAllowed: isAllowedBadwaveFilePath,
      });
    }

    // hostname が file 以外（badwave://C:/... 形式など）も拾う
    if (
      urlObj.protocol === "badwave:" &&
      urlObj.pathname &&
      urlObj.pathname !== "/auth/callback"
    ) {
      return await serveLocalFile(request, urlObj, {
        isPathAllowed: isAllowedBadwaveFilePath,
      });
    }

    return new Response("Not Found", { status: 404 });
  });
}

// 認証コールバックの処理
function handleAuthCallback(urlObj: URL): Response {
  const code = urlObj.searchParams.get("code");
  const error = urlObj.searchParams.get("error");

  if (error) {
    sendToMainWindow(CHANNELS.AUTH_CALLBACK, { error });
    return authCallbackPage(
      "認証に失敗しました。このタブを閉じてアプリに戻ってください。",
    );
  }

  if (code) {
    sendToMainWindow(CHANNELS.AUTH_CALLBACK, { code });
    return authCallbackPage(
      "認証成功！このタブを閉じてアプリに戻ってください。",
    );
  }

  return new Response("Bad Request", { status: 400 });
}

/** 認証コールバック時に表示するHTMLページ */
function authCallbackPage(message: string): Response {
  return new Response(
    `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <title>認証完了</title>
      <style>
        body {
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          display: flex;
          justify-content: center;
          align-items: center;
          height: 100vh;
          margin: 0;
          background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
          color: white;
        }
        .container {
          text-align: center;
          padding: 40px;
          background: rgba(255, 255, 255, 0.1);
          border-radius: 20px;
          backdrop-filter: blur(10px);
        }
        h1 { margin-bottom: 20px; }
        p { font-size: 18px; }
      </style>
    </head>
    <body>
      <div class="container">
        <h1>🎉</h1>
        <p>${message}</p>
      </div>
    </body>
    </html>
  `,
    { headers: { "Content-Type": "text/html" } },
  );
}
