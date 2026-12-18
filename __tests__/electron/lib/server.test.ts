import * as http from "http";
import { EventEmitter } from "events";
import { fork } from "child_process";
import type { ChildProcess } from "child_process";
import {
  checkServerReady,
  startNextServer,
  stopNextServer,
  waitForServerReady,
} from "@/electron/lib/server";

jest.mock("electron", () => ({
  app: {
    isPackaged: false,
    getAppPath: () => "/app",
  },
}));

jest.mock("child_process", () => ({
  fork: jest.fn(),
}));

jest.mock("@/electron/utils", () => ({
  debugLog: jest.fn(),
}));

function createMockProcess() {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: jest.Mock;
    killed: boolean;
    exitCode: number | null;
  };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.killed = false;
  proc.exitCode = null;
  proc.kill = jest.fn(() => {
    proc.killed = true;
  });
  return proc;
}

describe("electron/lib/server", () => {
  afterEach(() => {
    stopNextServer();
    jest.clearAllMocks();
  });

  describe("waitForServerReady", () => {
    it("stdout に Ready in が出力されたら probe が失敗中でも即座に resolve する", async () => {
      const proc = createMockProcess();
      const probe = jest.fn().mockRejectedValue(new Error("not ready"));

      const readyPromise = waitForServerReady(13000, proc as unknown as ChildProcess, {
        timeoutMs: 5000,
        probe,
      });

      proc.stdout.emit("data", Buffer.from("   ✓ Ready in 120ms\n"));
      await expect(readyPromise).resolves.toBeUndefined();
    });

    it("stdout 出力がなくてもフォールバック probe の成功で resolve する", async () => {
      const proc = createMockProcess();
      let attempts = 0;
      const probe = jest.fn().mockImplementation(async () => {
        attempts++;
        if (attempts < 2) {
          throw new Error("connecting");
        }
      });

      await expect(
        waitForServerReady(13000, proc as unknown as ChildProcess, {
          timeoutMs: 3000,
          probe,
        }),
      ).resolves.toBeUndefined();
      expect(probe).toHaveBeenCalledTimes(2);
    });

    it("子プロセスが起動前に exit したらタイムアウトを待たずに即 reject する", async () => {
      const proc = createMockProcess();
      const probe = jest.fn().mockRejectedValue(new Error("not ready"));

      const readyPromise = waitForServerReady(13000, proc as unknown as ChildProcess, {
        timeoutMs: 10000,
        probe,
      });

      proc.emit("exit", 1, null);
      await expect(readyPromise).rejects.toThrow(/exited prematurely/i);
    });

    it("子プロセスが error イベントを発火したら即 reject する", async () => {
      const proc = createMockProcess();
      const probe = jest.fn().mockRejectedValue(new Error("not ready"));

      const readyPromise = waitForServerReady(13000, proc as unknown as ChildProcess, {
        timeoutMs: 10000,
        probe,
      });

      proc.emit("error", new Error("spawn ENOENT"));
      await expect(readyPromise).rejects.toThrow("spawn ENOENT");
    });
  });

  describe("checkServerReady", () => {
    it("HEAD /logo.svg に対して 200 なら resolve し、500 なら reject する", async () => {
      let statusToReturn = 200;
      const requestedMethods: string[] = [];
      const requestedUrls: string[] = [];

      const server = http.createServer((req, res) => {
        requestedMethods.push(req.method || "");
        requestedUrls.push(req.url || "");
        res.statusCode = statusToReturn;
        res.end();
      });

      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", () => resolve());
      });

      try {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;

        await expect(checkServerReady(port)).resolves.toBeUndefined();

        statusToReturn = 500;
        await expect(checkServerReady(port)).rejects.toThrow("Status: 500");

        expect(requestedMethods).toEqual(["HEAD", "HEAD"]);
        expect(requestedUrls).toEqual(["/logo.svg", "/logo.svg"]);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe("startNextServer idempotency", () => {
    it("並列呼び出しでも fork は 1 回のみで同じポートを返し、stopNextServer 後は再起動できる", async () => {
      const proc1 = createMockProcess();
      const proc2 = createMockProcess();
      (fork as jest.Mock).mockReturnValueOnce(proc1).mockReturnValueOnce(proc2);

      const p1 = startNextServer();
      const p2 = startNextServer();

      // findAvailablePort 完了後に fork が走るのを待つ
      await new Promise((resolve) => setTimeout(resolve, 50));
      proc1.stdout.emit("data", Buffer.from(" ✓ Ready in 50ms\n"));

      const [port1, port2] = await Promise.all([p1, p2]);
      expect(port1).toBe(port2);
      expect(port1).toBeGreaterThan(0);
      expect(fork).toHaveBeenCalledTimes(1);

      // 起動済み状態での再呼び出しも fork しない
      const port3 = await startNextServer();
      expect(port3).toBe(port1);
      expect(fork).toHaveBeenCalledTimes(1);

      // stopNextServer 後はリセットされ次回は新しく起動する
      stopNextServer();
      expect(proc1.kill).toHaveBeenCalledTimes(1);

      const p4 = startNextServer();
      await new Promise((resolve) => setTimeout(resolve, 50));
      proc2.stdout.emit("data", Buffer.from(" ✓ Ready in 40ms\n"));
      const port4 = await p4;

      expect(port4).toBeGreaterThan(0);
      expect(fork).toHaveBeenCalledTimes(2);
    });
  });
});
