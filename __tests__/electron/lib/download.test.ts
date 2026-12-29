import { EventEmitter } from "events";
import * as fs from "fs";
import * as http from "http";
import * as https from "https";
import * as os from "os";
import * as path from "path";
import { downloadToFile } from "../../../electron/lib/download";

jest.mock("https", () => {
  const actual = jest.requireActual<typeof import("https")>("https");
  return {
    ...actual,
    get: jest.fn((...args: Parameters<typeof actual.get>) =>
      actual.get(...args),
    ),
  };
});

/** リクエストに応答する一時HTTPサーバーを立てる */
function startServer(
  handler: http.RequestListener,
): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ server, port });
    });
  });
}

describe("downloadToFile", () => {
  const createdFiles: string[] = [];

  afterEach(() => {
    for (const file of createdFiles.splice(0)) {
      try {
        fs.unlinkSync(file);
      } catch {
        // 既に削除されている場合は無視
      }
    }
  });

  it("ダウンロードした内容をファイルに書き出す", async () => {
    const body = "hello badwave";
    const { server, port } = await startServer((_req, res) => {
      res.writeHead(200, { "Content-Length": String(body.length) });
      res.end(body);
    });

    const dest = path.join(os.tmpdir(), `badwave-download-test-${Date.now()}.mp3`);
    createdFiles.push(dest);

    try {
      await downloadToFile(`http://127.0.0.1:${port}/song.mp3`, dest);
      expect(fs.readFileSync(dest, "utf-8")).toBe(body);
    } finally {
      server.close();
    }
  });

  it("書き込みに失敗してもクラッシュせず reject する", async () => {
    const { server, port } = await startServer((_req, res) => {
      res.writeHead(200, { "Content-Length": "5" });
      res.end("hello");
    });

    try {
      // 親ディレクトリが存在しないパス → WriteStream が 'error' を発火する
      const dest = path.join(
        os.tmpdir(),
        `badwave-missing-dir-${Date.now()}`,
        "song.mp3",
      );

      await expect(
        downloadToFile(`http://127.0.0.1:${port}/song.mp3`, dest),
      ).rejects.toThrow();
    } finally {
      server.close();
    }
  });

  it("リダイレクトループは上限で打ち切る", async () => {
    const dest = path.join(
      os.tmpdir(),
      `badwave-redirect-test-${Date.now()}.mp3`,
    );
    createdFiles.push(dest);

    let port = 0;
    const started = await startServer((_req, res) => {
      // 自分自身へリダイレクトし続ける
      res.writeHead(302, { Location: `http://127.0.0.1:${port}/loop.mp3` });
      res.end();
    });
    port = started.port;

    try {
      await expect(
        downloadToFile(`http://127.0.0.1:${port}/loop.mp3`, dest),
      ).rejects.toThrow(/Too many redirects/);
    } finally {
      started.server.close();
    }
  });

  it("相対 Location ヘッダのリダイレクトを解決してダウンロードできる", async () => {
    const body = "redirected content";
    const { server, port } = await startServer((req, res) => {
      if (req.url === "/start") {
        res.writeHead(302, { Location: "/final.mp3" });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Length": String(body.length) });
      res.end(body);
    });

    const dest = path.join(os.tmpdir(), `badwave-rel-redirect-${Date.now()}.mp3`);
    createdFiles.push(dest);

    try {
      await downloadToFile(`http://127.0.0.1:${port}/start`, dest);
      expect(fs.readFileSync(dest, "utf-8")).toBe(body);
    } finally {
      server.close();
    }
  });

  it("http/https 以外の初期 URL やリダイレクト先スキームを拒否する", async () => {
    const dest = path.join(os.tmpdir(), `badwave-proto-reject-${Date.now()}.mp3`);
    createdFiles.push(dest);

    await expect(downloadToFile("file:///etc/passwd", dest)).rejects.toThrow(
      /Only HTTP\/HTTPS/,
    );

    const { server, port } = await startServer((_req, res) => {
      res.writeHead(302, { Location: "file:///etc/passwd" });
      res.end();
    });

    try {
      await expect(
        downloadToFile(`http://127.0.0.1:${port}/bad-redirect`, dest),
      ).rejects.toThrow(/Only HTTP\/HTTPS/);
    } finally {
      server.close();
    }
  });

  it("HTTPS から HTTP へのリダイレクトダウングレードを拒否する", async () => {
    const dest = path.join(os.tmpdir(), `badwave-downgrade-${Date.now()}.mp3`);
    createdFiles.push(dest);

    const mockReq = Object.assign(new EventEmitter(), {
      setTimeout: jest.fn(),
      destroy: jest.fn(),
    });
    const mockRes = Object.assign(new EventEmitter(), {
      statusCode: 302,
      headers: { location: "http://example.com/downgraded.mp3" },
      destroy: jest.fn(),
    });

    const mockGet = https.get as unknown as jest.Mock;
    const originalImpl = mockGet.getMockImplementation();
    mockGet.mockImplementationOnce(((_url: unknown, cb: unknown) => {
      if (typeof cb === "function") {
        process.nextTick(() => cb(mockRes));
      }
      return mockReq;
    }) as unknown as typeof https.get);

    try {
      await expect(
        downloadToFile("https://example.com/start.mp3", dest),
      ).rejects.toThrow(/HTTPS to HTTP/i);
      expect(fs.existsSync(dest)).toBe(false);
    } finally {
      if (originalImpl) {
        mockGet.mockImplementation(originalImpl);
      }
    }
  });

  it("Content-Length が maxBytes を超える場合はダウンロードを拒否しファイルを残さない", async () => {
    const body = "x".repeat(50);
    const { server, port } = await startServer((_req, res) => {
      res.writeHead(200, { "Content-Length": String(body.length) });
      res.end(body);
    });

    const dest = path.join(os.tmpdir(), `badwave-maxlen-${Date.now()}.mp3`);
    createdFiles.push(dest);

    try {
      await expect(
        downloadToFile(`http://127.0.0.1:${port}/big.mp3`, dest, {
          maxBytes: 10,
        }),
      ).rejects.toThrow(/maximum size/i);
      expect(fs.existsSync(dest)).toBe(false);
    } finally {
      server.close();
    }
  });

  it("Content-Length が無くてもストリーミング中に maxBytes を超えたら中断しファイルを残さない", async () => {
    const { server, port } = await startServer((_req, res) => {
      res.writeHead(200);
      res.write("a".repeat(30));
      res.end("b".repeat(30));
    });

    const dest = path.join(os.tmpdir(), `badwave-maxstream-${Date.now()}.mp3`);
    createdFiles.push(dest);

    try {
      await expect(
        downloadToFile(`http://127.0.0.1:${port}/stream.mp3`, dest, {
          maxBytes: 20,
        }),
      ).rejects.toThrow(/maximum size/i);
      expect(fs.existsSync(dest)).toBe(false);
    } finally {
      server.close();
    }
  });
});
