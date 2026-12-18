import {
  R2_CORS_FILTER,
  isR2Url,
  setupR2CorsHeaders,
} from "@/electron/lib/cors";

describe("electron/lib/cors", () => {
  describe("isR2Url", () => {
    it("r2.dev および *.r2.dev の URL を true と判定する", () => {
      expect(isR2Url("https://pub-123.r2.dev/song.mp3")).toBe(true);
      expect(isR2Url("http://assets.r2.dev/cover.jpg")).toBe(true);
      expect(isR2Url("https://r2.dev/test.jpg")).toBe(true);
    });

    it("localhost や外部非 R2 ドメイン、不正 URL を false と判定する", () => {
      expect(isR2Url("http://localhost:3000/_next/static/chunk.js")).toBe(false);
      expect(isR2Url("https://evil-r2.dev/song.mp3")).toBe(false);
      expect(isR2Url("https://example.com/test.mp3")).toBe(false);
      expect(isR2Url("not-a-valid-url")).toBe(false);
    });
  });

  describe("setupR2CorsHeaders", () => {
    it("R2 専用 URL フィルタのみで onHeadersReceived を登録する", () => {
      const onHeadersReceived = jest.fn();
      setupR2CorsHeaders({ webRequest: { onHeadersReceived } as any });

      expect(onHeadersReceived).toHaveBeenCalledTimes(1);
      const [filter, listener] = onHeadersReceived.mock.calls[0];
      expect(filter).toEqual(R2_CORS_FILTER);
      expect(filter.urls).not.toContain("<all_urls>");
      expect(
        filter.urls.some((u: string) => u.includes("localhost")),
      ).toBe(false);
      expect(typeof listener).toBe("function");
    });

    it("R2 リソースには既存ヘッダを保持したまま CORS ヘッダを付与する", () => {
      const onHeadersReceived = jest.fn();
      setupR2CorsHeaders({ webRequest: { onHeadersReceived } as any });

      const listener = onHeadersReceived.mock.calls[0][1];
      const callback = jest.fn();
      const originalHeaders = { "Content-Type": ["audio/mpeg"] };

      listener(
        {
          url: "https://pub-123.r2.dev/song.mp3",
          responseHeaders: originalHeaders,
        },
        callback,
      );

      expect(callback).toHaveBeenCalledWith({
        responseHeaders: {
          "Content-Type": ["audio/mpeg"],
          "Access-Control-Allow-Origin": ["*"],
          "Access-Control-Allow-Methods": ["GET, HEAD, OPTIONS"],
          "Access-Control-Allow-Headers": ["*"],
        },
      });
      // 元のオブジェクトをミューテートしないこと
      expect(originalHeaders).toEqual({ "Content-Type": ["audio/mpeg"] });
    });

    it("非 R2 URL や不正 URL には CORS ヘッダを付与しない", () => {
      const onHeadersReceived = jest.fn();
      setupR2CorsHeaders({ webRequest: { onHeadersReceived } as any });

      const listener = onHeadersReceived.mock.calls[0][1];
      const callback1 = jest.fn();
      listener(
        {
          url: "http://localhost:3000/_next/static/chunk.js",
          responseHeaders: { "Content-Type": ["application/javascript"] },
        },
        callback1,
      );
      expect(callback1).toHaveBeenCalledWith({
        responseHeaders: { "Content-Type": ["application/javascript"] },
      });

      const callback2 = jest.fn();
      listener(
        {
          url: "invalid-url",
          responseHeaders: { "X-Test": ["1"] },
        },
        callback2,
      );
      expect(callback2).toHaveBeenCalledWith({
        responseHeaders: { "X-Test": ["1"] },
      });
    });
  });
});
