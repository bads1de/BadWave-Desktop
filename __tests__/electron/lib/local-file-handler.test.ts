import * as fs from "fs";
import * as path from "path";
import { serveLocalFile } from "../../../electron/lib/local-file-handler";

describe("serveLocalFile", () => {
  const testFilePath = path.join(__dirname, "test-media-file.mp3");
  const testData = Buffer.alloc(1024 * 100, "A"); // 100KB dummy data

  beforeAll(() => {
    fs.writeFileSync(testFilePath, testData);
  });

  afterAll(() => {
    if (fs.existsSync(testFilePath)) {
      fs.unlinkSync(testFilePath);
    }
  });

  it("should serve local file normally", async () => {
    const url = new URL(`badwave://file/${encodeURIComponent(testFilePath)}`);
    const request = new Request(url.toString());
    const response = await serveLocalFile(request, url);

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Length")).toBe(String(testData.length));
    expect(response.headers.get("Content-Type")).toBe("audio/mpeg");

    const reader = response.body?.getReader();
    expect(reader).toBeDefined();
    
    let receivedLength = 0;
    while (true) {
      const { done, value } = await reader!.read();
      if (done) break;
      receivedLength += value.length;
    }
    expect(receivedLength).toBe(testData.length);
  });

  it("should handle Range requests", async () => {
    const url = new URL(`badwave://file/${encodeURIComponent(testFilePath)}`);
    const request = new Request(url.toString(), {
      headers: {
        Range: "bytes=1000-1999",
      },
    });
    const response = await serveLocalFile(request, url);

    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Length")).toBe("1000");
    expect(response.headers.get("Content-Range")).toBe(`bytes 1000-1999/${testData.length}`);

    const reader = response.body?.getReader();
    expect(reader).toBeDefined();

    let receivedLength = 0;
    while (true) {
      const { done, value } = await reader!.read();
      if (done) break;
      receivedLength += value.length;
    }
    expect(receivedLength).toBe(1000);
  });

  it("should handle suffix Range requests (bytes=-N)", async () => {
    const url = new URL(`badwave://file/${encodeURIComponent(testFilePath)}`);
    const request = new Request(url.toString(), {
      headers: {
        Range: "bytes=-200",
      },
    });
    const response = await serveLocalFile(request, url);

    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Length")).toBe("200");
    expect(response.headers.get("Content-Range")).toBe(
      `bytes ${testData.length - 200}-${testData.length - 1}/${testData.length}`,
    );

    const reader = response.body?.getReader();
    expect(reader).toBeDefined();

    let receivedLength = 0;
    while (true) {
      const { done, value } = await reader!.read();
      if (done) break;
      receivedLength += value.length;
    }
    expect(receivedLength).toBe(200);
  });

  it("should handle client cancel without throwing Uncaught Exception", async () => {
    const url = new URL(`badwave://file/${encodeURIComponent(testFilePath)}`);
    const request = new Request(url.toString());
    const response = await serveLocalFile(request, url);

    const reader = response.body?.getReader();
    expect(reader).toBeDefined();

    // Read the first chunk
    const { done, value } = await reader!.read();
    expect(done).toBe(false);
    expect(value).toBeDefined();
    expect(value!.length).toBeGreaterThan(0);

    // Cancel the stream from consumer side (mimicking seek/abort/close)
    await reader!.cancel();

    // Wait a bit to let remaining fs.ReadStream events fire
    await new Promise((resolve) => setTimeout(resolve, 100));
  });

  it("should deny path traversal attempts", async () => {
    // さまざまなトラバーサルパスのパターン (path.join を使わず生の文字列結合で .. を残す)
    const baseDir = path.dirname(testFilePath).replace(/\\/g, "/");
    const traversalPaths = [
      baseDir + "/../test-media-file.mp3",
      baseDir + "/subdir/../../test-media-file.mp3",
      baseDir + "/..\\test-media-file.mp3",
    ];

    for (const p of traversalPaths) {
      const url = new URL(`badwave://file/${encodeURIComponent(p)}`);
      const request = new Request(url.toString());
      const response = await serveLocalFile(request, url);
      expect(response.status).toBe(403);
    }
  });

  it("should deny access if normalized path resolves outside intended boundaries or contains traversal patterns after normalization", async () => {
    const maliciousPaths = [
      "C:\\Windows\\System32\\cmd.exe",
      "C:/Windows/System32/cmd.exe",
      "/etc/passwd",
    ];

    for (const p of maliciousPaths) {
      const url = new URL(`badwave://file/${encodeURIComponent(p)}`);
      const request = new Request(url.toString());
      const response = await serveLocalFile(request, url);
      expect(response.status).toBe(403);
    }
  });

  it("should handle HEAD requests without reading file body", async () => {
    const url = new URL(`badwave://file/${encodeURIComponent(testFilePath)}`);
    const request = new Request(url.toString(), { method: "HEAD" });
    const response = await serveLocalFile(request, url);

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Length")).toBe(String(testData.length));
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    expect(response.headers.get("Content-Type")).toBe("audio/mpeg");
    expect(response.body).toBeNull();
  });

  it("should handle 0-byte files safely for normal and Range requests", async () => {
    const emptyFilePath = path.join(__dirname, "test-empty-file.mp3");
    fs.writeFileSync(emptyFilePath, Buffer.alloc(0));

    try {
      const url = new URL(`badwave://file/${encodeURIComponent(emptyFilePath)}`);

      const normalRes = await serveLocalFile(new Request(url.toString()), url);
      expect(normalRes.status).toBe(200);
      expect(normalRes.headers.get("Content-Length")).toBe("0");

      const rangeRes = await serveLocalFile(
        new Request(url.toString(), { headers: { Range: "bytes=0-10" } }),
        url,
      );
      expect(rangeRes.status).toBe(416);
      expect(rangeRes.headers.get("Content-Range")).toBe("bytes */0");
    } finally {
      if (fs.existsSync(emptyFilePath)) {
        fs.unlinkSync(emptyFilePath);
      }
    }
  });

  it("caps open-ended Range requests (bytes=start-) at maxOpenRangeChunkSize", async () => {
    const url = new URL(`badwave://file/${encodeURIComponent(testFilePath)}`);

    const res1 = await serveLocalFile(
      new Request(url.toString(), { headers: { Range: "bytes=0-" } }),
      url,
      { maxOpenRangeChunkSize: 16384 },
    );
    expect(res1.status).toBe(206);
    expect(res1.headers.get("Content-Length")).toBe("16384");
    expect(res1.headers.get("Content-Range")).toBe(
      `bytes 0-16383/${testData.length}`,
    );
    const buf1 = Buffer.from(await res1.arrayBuffer());
    expect(buf1.length).toBe(16384);

    const res2 = await serveLocalFile(
      new Request(url.toString(), { headers: { Range: "bytes=16384-" } }),
      url,
      { maxOpenRangeChunkSize: 16384 },
    );
    expect(res2.status).toBe(206);
    expect(res2.headers.get("Content-Length")).toBe("16384");
    expect(res2.headers.get("Content-Range")).toBe(
      `bytes 16384-32767/${testData.length}`,
    );

    const resTail = await serveLocalFile(
      new Request(url.toString(), { headers: { Range: "bytes=98304-" } }),
      url,
      { maxOpenRangeChunkSize: 16384 },
    );
    expect(resTail.status).toBe(206);
    expect(resTail.headers.get("Content-Length")).toBe(
      String(testData.length - 98304),
    );
    expect(resTail.headers.get("Content-Range")).toBe(
      `bytes 98304-${testData.length - 1}/${testData.length}`,
    );
  });

  it("respects explicit end in Range requests even when larger than maxOpenRangeChunkSize", async () => {
    const url = new URL(`badwave://file/${encodeURIComponent(testFilePath)}`);
    const res = await serveLocalFile(
      new Request(url.toString(), { headers: { Range: "bytes=0-49999" } }),
      url,
      { maxOpenRangeChunkSize: 16384 },
    );

    expect(res.status).toBe(206);
    expect(res.headers.get("Content-Length")).toBe("50000");
    expect(res.headers.get("Content-Range")).toBe(
      `bytes 0-49999/${testData.length}`,
    );
  });

  it("adds ETag and Cache-Control for image files and returns 304 on If-None-Match", async () => {
    const imagePath = path.join(__dirname, "test-cover-image.png");
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    fs.writeFileSync(imagePath, pngBytes);

    try {
      const url = new URL(`badwave://file/${encodeURIComponent(imagePath)}`);
      const res1 = await serveLocalFile(new Request(url.toString()), url);
      expect(res1.status).toBe(200);
      expect(res1.headers.get("Cache-Control")).toBe(
        "public, max-age=3600, must-revalidate",
      );
      const etag = res1.headers.get("ETag");
      expect(etag).toBeTruthy();

      const res304 = await serveLocalFile(
        new Request(url.toString(), {
          headers: { "If-None-Match": etag! },
        }),
        url,
      );
      expect(res304.status).toBe(304);
      expect(res304.body).toBeNull();

      const res200 = await serveLocalFile(
        new Request(url.toString(), {
          headers: { "If-None-Match": '"stale-etag"' },
        }),
        url,
      );
      expect(res200.status).toBe(200);
    } finally {
      if (fs.existsSync(imagePath)) {
        fs.unlinkSync(imagePath);
      }
    }
  });

  it("adds ETag and private no-cache Cache-Control for audio files", async () => {
    const url = new URL(`badwave://file/${encodeURIComponent(testFilePath)}`);
    const res = await serveLocalFile(new Request(url.toString()), url);

    expect(res.status).toBe(200);
    expect(res.headers.get("ETag")).toBeTruthy();
    expect(res.headers.get("Cache-Control")).toBe("private, no-cache");
  });

  it("denies access with 403 when isPathAllowed returns false and preserves CORS headers", async () => {
    const url = new URL(`badwave://file/${encodeURIComponent(testFilePath)}`);
    const isPathAllowed = jest.fn().mockReturnValue(false);

    const res = await serveLocalFile(new Request(url.toString()), url, {
      isPathAllowed,
    });

    expect(isPathAllowed).toHaveBeenCalledWith(expect.stringContaining("test-media-file.mp3"));
    expect(res.status).toBe(403);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });
});
