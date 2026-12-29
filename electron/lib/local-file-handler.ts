import * as fs from "fs";
import * as path from "path";
import { MEDIA_MIME_TYPES } from "../constants";
import { hasPathTraversal } from "./path-guard";

/** 終了位置未指定の Range リクエスト (bytes=start-) に適用する最大チャンクサイズ (2MB) */
export const MAX_OPEN_RANGE_CHUNK_SIZE = 2 * 1024 * 1024;

export interface ServeLocalFileOptions {
  /** 終了位置未指定の Range リクエストの上限チャンクサイズ（テスト用上書き可） */
  maxOpenRangeChunkSize?: number;
  /** 許可ディレクトリ・承認済みファイル判定コールバック（省略時は無制限・テスト用） */
  isPathAllowed?: (filePath: string) => boolean;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Expose-Headers":
    "Content-Length, Content-Range, Accept-Ranges, ETag",
  // Web Audio / <audio> がカスタムプロトコルを tainted 扱いにしないため
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Cross-Origin-Embedder-Policy": "credentialless",
};

function buildCacheHeaders(
  stat: fs.Stats,
  contentType: string,
): Record<string, string> {
  const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
  const cacheControl = contentType.startsWith("image/")
    ? "public, max-age=3600, must-revalidate"
    : "private, no-cache";
  return {
    ETag: etag,
    "Cache-Control": cacheControl,
  };
}

function isEtagMatched(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(",").some((tag) => {
    const trimmed = tag.trim();
    return trimmed === "*" || trimmed === etag || trimmed === `W/${etag}`;
  });
}

async function readFileRange(
  filePath: string,
  start: number,
  length: number,
): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(length);
  const handle = await fs.promises.open(filePath, "r");
  try {
    let totalRead = 0;
    while (totalRead < length) {
      const { bytesRead } = await handle.read(
        buf,
        totalRead,
        length - totalRead,
        start + totalRead,
      );
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    return totalRead === length ? buf : buf.subarray(0, totalRead);
  } finally {
    await handle.close();
  }
}

function resolveFilePath(urlObj: URL): string {
  // badwave://file/<encoded-path>
  // Chromium は pathname をデコード済みのことがある（C:/Users/... や C:\Users\...）
  let raw = urlObj.pathname.startsWith("/")
    ? urlObj.pathname.slice(1)
    : urlObj.pathname;

  try {
    raw = decodeURIComponent(raw);
  } catch {
    // 既にデコード済み
  }

  // Windows: /C:/Users/... → C:/Users/...
  if (/^\/[A-Za-z]:/.test("/" + raw)) {
    raw = raw.replace(/^\//, "");
  }

  return raw;
}

/**
 * ローカルファイルへのリクエストを処理する
 * Rangeリクエスト対応（シーク・メタデータ読み込み用）
 *
 * Electron 42 以降、Readable.toWeb のストリームは media で不安定なため
 * Buffer で返す（ファイルサイズは曲なので数MB程度）
 */
export async function serveLocalFile(
  request: Request,
  urlObj: URL,
  options?: ServeLocalFileOptions,
): Promise<Response> {
  try {
    const method = request.method.toUpperCase();
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const filePath = resolveFilePath(urlObj);

    // ディレクトリトラバーサル対策
    if (hasPathTraversal(filePath)) {
      return new Response("Forbidden", { status: 403, headers: CORS_HEADERS });
    }

    // 拡張子チェック
    const ext = path.extname(filePath).toLowerCase();
    if (!ext || !MEDIA_MIME_TYPES[ext]) {
      return new Response("Forbidden", { status: 403, headers: CORS_HEADERS });
    }

    // 許可ディレクトリ / 承認済みファイル制限（多層防御）
    if (options?.isPathAllowed && !options.isPathAllowed(filePath)) {
      return new Response("Forbidden", { status: 403, headers: CORS_HEADERS });
    }

    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) {
      return new Response("Not Found", { status: 404, headers: CORS_HEADERS });
    }

    const fileSize = stat.size;
    const contentType = MEDIA_MIME_TYPES[ext];
    const cacheHeaders = buildCacheHeaders(stat, contentType);
    const maxOpenChunk = Math.max(
      1,
      options?.maxOpenRangeChunkSize ?? MAX_OPEN_RANGE_CHUNK_SIZE,
    );

    const rangeHeader = request.headers.get("Range");
    if (rangeHeader) {
      if (fileSize === 0) {
        return new Response(null, {
          status: 416,
          headers: {
            ...CORS_HEADERS,
            "Content-Range": "bytes */0",
          },
        });
      }

      const parts = rangeHeader.replace(/bytes=/, "").split("-");

      let start: number;
      let end: number;

      if (parts[0] === "") {
        const suffixLength = parseInt(parts[1], 10);
        end = fileSize - 1;
        start = Number.isNaN(suffixLength)
          ? 0
          : Math.max(0, Math.min(fileSize - suffixLength, fileSize - 1));
      } else {
        const parsedStart = parseInt(parts[0], 10);
        start = Number.isNaN(parsedStart)
          ? 0
          : Math.max(0, Math.min(parsedStart, fileSize - 1));

        if (!parts[1]) {
          // bytes=start- はチャンク上限でキャップし、大容量ファイルでのメモリスパイク・TTFB遅延を防ぐ
          end = Math.min(start + maxOpenChunk - 1, fileSize - 1);
        } else {
          const parsedEnd = parseInt(parts[1], 10);
          end = Number.isNaN(parsedEnd)
            ? fileSize - 1
            : Math.max(start, Math.min(parsedEnd, fileSize - 1));
        }
      }

      const chunkSize = end - start + 1;
      const rangeHeaders = {
        ...CORS_HEADERS,
        ...cacheHeaders,
        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
        "Accept-Ranges": "bytes",
        "Content-Length": String(chunkSize),
        "Content-Type": contentType,
      };

      if (method === "HEAD") {
        return new Response(null, {
          status: 206,
          headers: rangeHeaders,
        });
      }

      const buf = await readFileRange(filePath, start, chunkSize);
      const actualHeaders =
        buf.length === chunkSize
          ? rangeHeaders
          : {
              ...rangeHeaders,
              "Content-Length": String(buf.length),
              "Content-Range": `bytes ${start}-${start + Math.max(0, buf.length - 1)}/${fileSize}`,
            };

      return new Response(buf, {
        status: 206,
        headers: actualHeaders,
      });
    }

    if (isEtagMatched(request.headers.get("If-None-Match"), cacheHeaders.ETag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ...CORS_HEADERS,
          ...cacheHeaders,
        },
      });
    }

    const headers = {
      ...CORS_HEADERS,
      ...cacheHeaders,
      "Content-Length": String(fileSize),
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
    };

    if (method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers,
      });
    }

    if (fileSize === 0) {
      return new Response(Buffer.alloc(0), {
        status: 200,
        headers,
      });
    }

    const buf = await fs.promises.readFile(filePath);

    return new Response(buf, {
      status: 200,
      headers,
    });
  } catch (err) {
    console.error("[badwave] Local file fetch error:", err);
    return new Response("Not Found", { status: 404, headers: CORS_HEADERS });
  }
}
