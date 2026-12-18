import { app } from "electron";
import * as path from "path";
import * as http from "http";
import { ChildProcess, fork } from "child_process";
import { debugLog } from "../utils";

let serverProcess: ChildProcess | null = null;
let readyPort: number | null = null;
let startingPromise: Promise<number> | null = null;

const DEFAULT_READY_TIMEOUT_MS = 15_000;
const POLL_BACKOFF_MS = [50, 100, 200, 250] as const;

export interface WaitForServerReadyOptions {
  timeoutMs?: number;
  probe?: (port: number) => Promise<void>;
}

/**
 * OS に空きポートを 1 回のシステムコールで割り当てさせて取得する
 */
export async function findAvailablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((err) => {
        if (err) {
          reject(err);
        } else if (port > 0) {
          resolve(port);
        } else {
          reject(new Error("Failed to allocate port"));
        }
      });
    });
  });
}

/**
 * サーバーの準備状態をチェックする（軽量な静的アセットへの HEAD リクエスト）
 * トップページ "/" へのフル GET による初回 SSR 二重実行を避ける。
 */
export function checkServerReady(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/logo.svg",
        method: "HEAD",
      },
      (res) => {
        res.resume();
        if (settled) return;
        settled = true;
        if (res.statusCode && res.statusCode < 500) {
          resolve();
        } else {
          reject(new Error(`Status: ${res.statusCode}`));
        }
      },
    );
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    req.setTimeout(1000, () => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(new Error("Timeout"));
    });
    req.end();
  });
}

/**
 * Next.js Standalone サーバーの準備完了を待機する
 * - stdout の "Ready in ..." を検知したらポーリング待ちなしで即座に解決
 * - プロセスの早期 exit / error を即座に検知してタイムアウト待ちを回避
 * - 念のため短い指数バックオフの HEAD プローブもフォールバックとして並列実行
 */
export function waitForServerReady(
  port: number,
  proc: ChildProcess,
  options?: WaitForServerReadyOptions,
): Promise<void> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const probe = options?.probe ?? checkServerReady;

  return new Promise((resolve, reject) => {
    let settled = false;
    let pollTimer: NodeJS.Timeout | null = null;
    let attempt = 0;

    const cleanup = () => {
      proc.stdout?.off("data", onStdout);
      proc.off("exit", onExit);
      proc.off("error", onError);
      clearTimeout(overallTimer);
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
    };

    const finishResolve = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onStdout = (data: Buffer | string) => {
      if (/Ready in /i.test(data.toString())) {
        finishResolve();
      }
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      finishReject(
        new Error(
          `Next.js server exited prematurely (code=${code}, signal=${signal})`,
        ),
      );
    };

    const onError = (error: Error) => {
      finishReject(error);
    };

    const overallTimer = setTimeout(() => {
      finishReject(new Error("Server did not start in time"));
    }, timeoutMs);

    const scheduleNextPoll = () => {
      if (settled) return;
      const delay =
        POLL_BACKOFF_MS[Math.min(attempt, POLL_BACKOFF_MS.length - 1)];
      attempt++;
      pollTimer = setTimeout(async () => {
        if (settled) return;
        try {
          await probe(port);
          finishResolve();
        } catch {
          scheduleNextPoll();
        }
      }, delay);
    };

    proc.stdout?.on("data", onStdout);
    proc.once("exit", onExit);
    proc.once("error", onError);
    scheduleNextPoll();
  });
}

/**
 * Next.js Standaloneサーバーを起動する（冪等：起動済み・起動中なら同じポートを返す）
 * 本番モードでのみ使用される
 */
export async function startNextServer(): Promise<number> {
  if (
    serverProcess &&
    !serverProcess.killed &&
    serverProcess.exitCode === null &&
    readyPort !== null
  ) {
    return readyPort;
  }

  if (startingPromise) {
    return startingPromise;
  }

  startingPromise = (async () => {
    // Standaloneサーバーのパスを構築
    // パッケージ化後: resources/standalone/server.js
    const serverPath = app.isPackaged
      ? path.join(process.resourcesPath, "standalone", "server.js")
      : path.join(app.getAppPath(), ".next", "standalone", "server.js");

    debugLog(`Starting Next.js server from: ${serverPath}`);

    const port = await findAvailablePort();

    const env = {
      ...process.env,
      PORT: String(port),
      HOSTNAME: "localhost",
      NODE_ENV: "production" as const,
    };

    const proc = fork(serverPath, [], {
      env,
      stdio: ["pipe", "pipe", "pipe", "ipc"],
    });
    serverProcess = proc;

    proc.stdout?.on("data", (data) => {
      debugLog(`[Next.js Server] ${data.toString()}`);
    });

    proc.stderr?.on("data", (data) => {
      console.error(`[Next.js Server Error] ${data.toString()}`);
    });

    try {
      await waitForServerReady(port, proc);
      readyPort = port;
      debugLog(`Next.js server is ready on port ${port}`);
      return port;
    } catch (error) {
      readyPort = null;
      startingPromise = null;
      if (serverProcess === proc) {
        if (!proc.killed && proc.exitCode === null) {
          proc.kill();
        }
        serverProcess = null;
      }
      throw error;
    }
  })();

  return startingPromise;
}

/**
 * サーバーを停止する
 */
export function stopNextServer(): void {
  readyPort = null;
  startingPromise = null;
  if (serverProcess) {
    debugLog("Stopping Next.js server...");
    serverProcess.kill();
    serverProcess = null;
  }
}
