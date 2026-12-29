import { CHANNELS } from "../channels";
import { app, dialog, ipcMain, shell } from "electron";
import { spawn, ChildProcess } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as mm from "music-metadata";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { songs } from "../db/schema";
import store from "../lib/store";
import {
  ELECTRON_STORE_KEYS,
  VISUALIZER_OUTPUT_FPS,
  VISUALIZER_OUTPUT_SIZE,
} from "../constants";
import {
  validateInput,
  visualizerCancelSchema,
  visualizerOpenOutputSchema,
  visualizerPrepareSchema,
  visualizerStartSchema,
} from "../lib/ipc-validate";
import {
  allowFile,
  clearAllowedFiles,
  isFileAllowed,
  isPathInsideDirectory,
} from "../lib/allowed-directories";
import { assertAllowedMediaPath } from "../lib/path-guard";
import { isLocalSongId, extractFilePathFromLocalId } from "../lib/song-id";
import { downloadToFile } from "../lib/download";
import { sendToMainWindow } from "../lib/window-manager";
import { debugLog } from "../utils";
import { getErrorMessage } from "../lib/error";
import type {
  VisualizerCrop,
  VisualizerOptions,
  VisualizerPrepareResult,
  VisualizerProgressEvent,
  VisualizerSavedSettings,
  VisualizerStartResult,
} from "../../types/local";

const STORE_KEY = ELECTRON_STORE_KEYS.VISUALIZER_SETTINGS;

function getTempRoot(): string {
  return path.join(app.getPath("temp"), "badwave-visualizer");
}

function getPreviewDir(): string {
  return path.join(getTempRoot(), "previews");
}

function getJobsDir(): string {
  return path.join(getTempRoot(), "jobs");
}

const AUDIO_MAX_BYTES = 300 * 1024 * 1024;
const IMAGE_MAX_BYTES = 50 * 1024 * 1024;
const REMOTE_TIMEOUT_MS = 5 * 60 * 1000;
const RENDER_TIMEOUT_MS = 60 * 60 * 1000;
const CANCEL_GRACE_MS = 3000;

interface ActiveJob {
  jobId: string;
  songId: string;
  child: ChildProcess | null;
  tempDir: string;
  cancelFile: string;
  outputPath: string;
  canceled: boolean;
  timedOut: boolean;
  timeout: NodeJS.Timeout | null;
  forceKillTimer: NodeJS.Timeout | null;
  lastError: { code?: string; message?: string } | null;
  seed?: number;
}

let activeJob: ActiveJob | null = null;

function resolveOutputDir(): string {
  const settings = readSettings();
  let baseOutputParent: string;
  try {
    baseOutputParent = app.getPath("downloads");
  } catch {
    baseOutputParent = app.getPath("videos");
  }
  return (
    settings.outputDir || path.join(baseOutputParent, "BadWave Visualizer")
  );
}

class VisualizerJobError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "VisualizerJobError";
    this.code = code;
  }
}

function toStartResult(error: unknown): VisualizerStartResult {
  if (error instanceof VisualizerJobError) {
    return { success: false, code: error.code, error: error.message };
  }
  return {
    success: false,
    code: "E_INTERNAL",
    error: getErrorMessage(error, "生成中にエラーが発生しました"),
  };
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function decodeBadwavePath(value: string): string {
  if (!value.startsWith("badwave://")) {
    return value;
  }

  let raw = value;
  if (raw.startsWith("badwave://file/")) {
    raw = raw.slice("badwave://file/".length);
  } else {
    raw = raw.slice("badwave://".length);
  }

  try {
    raw = decodeURIComponent(raw);
  } catch {
    // 既にデコード済み
  }

  if (/^\/[A-Za-z]:/.test(raw)) {
    raw = raw.slice(1);
  }
  return raw;
}

function toBadwaveUrl(filePath: string): string {
  return `badwave://file/${encodeURIComponent(filePath)}`;
}

function existingMediaPath(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const filePath = decodeBadwavePath(value);
  try {
    assertAllowedMediaPath(filePath);
    if (fs.statSync(filePath).isFile()) {
      return filePath;
    }
  } catch {
    // 存在しない・拡張子が不正
  }
  return undefined;
}

function inferExtension(value: string, fallback: string): string {
  try {
    const ext = path.extname(new URL(value).pathname).toLowerCase();
    if (ext && /^\.[a-z0-9]{1,5}$/.test(ext)) {
      return ext;
    }
  } catch {
    // URL でない
  }
  return fallback;
}

async function stageRemote(
  url: string,
  destPath: string,
  maxBytes: number,
  code: string,
): Promise<void> {
  if (!isHttpUrl(url)) {
    throw new VisualizerJobError(code, "http/https 以外のURLは使用できません。");
  }
  try {
    await downloadToFile(url, destPath, {
      timeoutMs: REMOTE_TIMEOUT_MS,
      maxBytes,
    });
    const stat = await fs.promises.stat(destPath);
    if (stat.size <= 0) {
      throw new Error("empty file");
    }
    if (stat.size > maxBytes) {
      throw new Error("file too large");
    }
  } catch (error) {
    await fs.promises.unlink(destPath).catch(() => {});
    throw new VisualizerJobError(
      code,
      `ファイルの取得に失敗しました: ${getErrorMessage(error)}`,
    );
  }
}

interface ResolvedSong {
  id: string;
  title: string;
  author: string;
  audioLocal?: string;
  audioUrl?: string;
  imageLocal?: string;
  imageUrl?: string;
  videoLocal?: string;
  videoUrl?: string;
}

async function resolveSong(songId: string): Promise<ResolvedSong | null> {
  if (isLocalSongId(songId)) {
    const filePath = extractFilePathFromLocalId(songId);
    if (!filePath) return null;
    let title = path.basename(filePath, path.extname(filePath));
    let author = "Unknown Artist";
    try {
      const metadata = await mm.parseFile(filePath);
      title = metadata.common.title || title;
      author = metadata.common.artist || author;
    } catch {
      // メタデータが読めなくてもファイル名で続行
    }
    return {
      id: songId,
      title,
      author,
      audioLocal: existingMediaPath(filePath),
    };
  }

  const db = getDb();
  const row = await db.query.songs.findFirst({
    where: eq(songs.id, songId),
  });
  if (!row) return null;

  const audioLocal = existingMediaPath(row.songPath);
  const imageLocal = existingMediaPath(row.imagePath);
  const videoLocal = existingMediaPath(row.videoPath);
  const audioUrl =
    row.originalSongPath ||
    (row.songPath && isHttpUrl(row.songPath) ? row.songPath : undefined);
  const imageUrl =
    row.originalImagePath ||
    (row.imagePath && isHttpUrl(row.imagePath) ? row.imagePath : undefined);
  const videoUrl =
    row.originalVideoPath ||
    (row.videoPath && isHttpUrl(row.videoPath) ? row.videoPath : undefined);

  return {
    id: row.id,
    title: row.title,
    author: row.author,
    audioLocal,
    audioUrl,
    imageLocal,
    imageUrl,
    videoLocal,
    videoUrl,
  };
}

async function extractEmbeddedCover(
  audioPath: string,
  destDir: string,
  prefix = "cover",
): Promise<string | null> {
  try {
    const metadata = await mm.parseFile(audioPath);
    const pictures = metadata.common.picture;
    if (!pictures || pictures.length === 0) {
      return null;
    }
    const front =
      pictures.find((picture) =>
        picture.type?.toLowerCase().includes("front"),
      ) ?? pictures[0];
    const format = front.format?.toLowerCase() ?? "";
    const ext = format.includes("png")
      ? ".png"
      : format.includes("webp")
        ? ".webp"
        : ".jpg";
    const destPath = path.join(destDir, `${prefix}${ext}`);
    await fs.promises.mkdir(destDir, { recursive: true });
    await fs.promises.writeFile(destPath, Buffer.from(front.data));
    return destPath;
  } catch (error) {
    debugLog(
      `[Visualizer] 埋め込みアートの抽出に失敗: ${getErrorMessage(error)}`,
    );
    return null;
  }
}

function readSettings(): VisualizerSavedSettings {
  const raw = store.get(STORE_KEY) as VisualizerSavedSettings | undefined;
  if (!raw || typeof raw !== "object") {
    return { songs: {} };
  }
  return {
    ...raw,
    songs: raw.songs && typeof raw.songs === "object" ? raw.songs : {},
  };
}

function writeSettings(settings: VisualizerSavedSettings): void {
  store.set(STORE_KEY, settings);
}

function saveCrop(
  songId: string,
  crop: VisualizerCrop,
  options: VisualizerOptions,
): void {
  const settings = readSettings();
  settings.songs = {
    ...(settings.songs ?? {}),
    [songId]: {
      centerX: crop.centerX,
      centerY: crop.centerY,
      scale: crop.scale,
      options: {
        fps: VISUALIZER_OUTPUT_FPS,
        durationSec: options.durationSec,
        crf: options.crf,
        seed: options.seed,
        themeColor: options.themeColor,
        intensity: options.intensity,
        useGpu: options.useGpu,
      },
    },
  };
  writeSettings(settings);
}

function resolvePythonPaths(): { pythonPath: string; scriptPath: string } {
  if (!app.isPackaged) {
    const rootDir = path.join(__dirname, "../..");
    return {
      pythonPath: path.join(
        rootDir,
        "python",
        "venv",
        "Scripts",
        "python.exe",
      ),
      scriptPath: path.join(rootDir, "python", "music_visualizer.py"),
    };
  }
  return {
    pythonPath: path.join(process.resourcesPath, "python", "python.exe"),
    scriptPath: path.join(
      process.resourcesPath,
      "python",
      "music_visualizer.py",
    ),
  };
}

function sanitizeFilename(title: string): string {
  const base =
    title
      .normalize("NFKC")
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "Untitled";
  return /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(base)
    ? `_${base}`
    : base;
}

function timestamp(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

async function moveOutputToLibrary(
  tempOutput: string,
  title: string,
): Promise<string> {
  const outputDir = resolveOutputDir();
  await fs.promises.mkdir(outputDir, { recursive: true });

  const base = `${sanitizeFilename(title)}_visualizer_${timestamp()}`;
  let finalPath = path.join(outputDir, `${base}.mp4`);
  let counter = 1;
  while (fs.existsSync(finalPath)) {
    finalPath = path.join(outputDir, `${base}-${counter}.mp4`);
    counter += 1;
  }

  try {
    await fs.promises.rename(tempOutput, finalPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EXDEV") {
      throw error;
    }
    await fs.promises.copyFile(tempOutput, finalPath);
    await fs.promises.unlink(tempOutput).catch(() => {});
  }
  return finalPath;
}

function sendProgress(event: VisualizerProgressEvent): void {
  sendToMainWindow(CHANNELS.VISUALIZER_PROGRESS, event);
}

function parseProgressLine(
  line: string,
  job: ActiveJob,
): { type?: string } {
  const trimmed = line.trim();
  if (!trimmed) return {};
  try {
    const payload = JSON.parse(trimmed) as {
      type?: string;
      phase?: VisualizerProgressEvent["phase"];
      current?: number;
      total?: number;
      percent?: number;
      message?: string;
      code?: string;
      seed?: number;
    };
    if (payload.type === "progress" || payload.type === "phase") {
      sendProgress({
        songId: job.songId,
        jobId: job.jobId,
        phase: payload.phase ?? "render",
        current: payload.current,
        total: payload.total,
        percent: payload.percent,
        message: payload.message,
      });
    } else if (payload.type === "done") {
      job.seed = payload.seed;
      sendProgress({
        songId: job.songId,
        jobId: job.jobId,
        phase: "done",
        percent: 100,
      });
    } else if (payload.type === "error") {
      // タイムアウト発火後に Python が cancel ファイルを検知して返す E_CANCELED で上書きしない
      if (job.timedOut) {
        return payload;
      }
      job.lastError = {
        code: payload.code,
        message: payload.message,
      };
      sendProgress({
        songId: job.songId,
        jobId: job.jobId,
        phase: "error",
        code: payload.code,
        message: payload.message,
      });
    }
    return payload;
  } catch {
    debugLog(`[Visualizer] ${trimmed}`);
    return {};
  }
}

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } catch {
      child.kill();
    }
  } else {
    try {
      child.kill("SIGKILL");
    } catch {
      // already exited
    }
  }
}

async function cleanupJobDir(tempDir: string): Promise<void> {
  await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
}

async function runVisualizerJob(
  song: ResolvedSong,
  request: {
    jobId: string;
    imageOverridePath?: string;
    crop: VisualizerCrop;
    cropValues: { cropX: number; cropY: number; cropScale: number };
    options: VisualizerOptions;
  },
): Promise<VisualizerStartResult> {
  if (activeJob) {
    return {
      success: false,
      code: "E_BUSY",
      error: "他の動画を生成中です。完了を待ってください。",
    };
  }

  const { pythonPath, scriptPath } = resolvePythonPaths();
  if (!fs.existsSync(pythonPath) || !fs.existsSync(scriptPath)) {
    return {
      success: false,
      code: "E_PYTHON_NOT_FOUND",
      error: "動画生成エンジンが見つかりません。アプリを再インストールしてください。",
    };
  }

  const { jobId } = request;
  const tempDir = path.join(getJobsDir(), jobId);
  const outputPath = path.join(tempDir, "render.mp4");
  const cancelFile = path.join(tempDir, "cancel");
  const startedAt = Date.now();

  // ステージング中の競合・キャンセルに備え、最初の await より前に同期的にジョブを登録する
  const job: ActiveJob = {
    jobId,
    songId: song.id,
    child: null,
    tempDir,
    cancelFile,
    outputPath,
    canceled: false,
    timedOut: false,
    timeout: null,
    forceKillTimer: null,
    lastError: null,
  };
  activeJob = job;

  try {
    await fs.promises.mkdir(tempDir, { recursive: true });
    if (job.canceled) {
      throw new VisualizerJobError("E_CANCELED", "生成をキャンセルしました。");
    }

    sendProgress({
      songId: song.id,
      jobId,
      phase: "prepare",
      message: "素材を準備中...",
    });

    let audioPath: string;
    if (song.audioLocal) {
      audioPath = song.audioLocal;
    } else if (song.audioUrl) {
      audioPath = path.join(
        tempDir,
        `audio${inferExtension(song.audioUrl, ".mp3")}`,
      );
      await stageRemote(
        song.audioUrl,
        audioPath,
        AUDIO_MAX_BYTES,
        "E_AUDIO_NOT_FOUND",
      );
    } else if (song.videoLocal) {
      audioPath = song.videoLocal;
    } else if (song.videoUrl) {
      audioPath = path.join(
        tempDir,
        `video${inferExtension(song.videoUrl, ".mp4")}`,
      );
      await stageRemote(
        song.videoUrl,
        audioPath,
        AUDIO_MAX_BYTES,
        "E_AUDIO_NOT_FOUND",
      );
    } else {
      throw new VisualizerJobError(
        "E_AUDIO_NOT_FOUND",
        "音源が見つかりません。曲をダウンロードしてから再試行してください。",
      );
    }

    if (job.canceled) {
      throw new VisualizerJobError("E_CANCELED", "生成をキャンセルしました。");
    }

    let imagePath: string;
    if (request.imageOverridePath) {
      assertAllowedMediaPath(request.imageOverridePath);
      if (!isFileAllowed(request.imageOverridePath)) {
        throw new VisualizerJobError(
          "E_IMAGE_NOT_FOUND",
          "選択した画像は許可されていません。画像を選択し直してください。",
        );
      }
      if (!fs.existsSync(request.imageOverridePath)) {
        throw new VisualizerJobError(
          "E_IMAGE_NOT_FOUND",
          "選択した画像が見つかりません。",
        );
      }
      imagePath = request.imageOverridePath;
    } else if (song.imageLocal) {
      imagePath = song.imageLocal;
    } else if (song.imageUrl) {
      imagePath = path.join(
        tempDir,
        `cover${inferExtension(song.imageUrl, ".jpg")}`,
      );
      await stageRemote(
        song.imageUrl,
        imagePath,
        IMAGE_MAX_BYTES,
        "E_IMAGE_NOT_FOUND",
      );
    } else if (song.audioLocal) {
      const cover = await extractEmbeddedCover(song.audioLocal, tempDir);
      if (!cover) {
        throw new VisualizerJobError(
          "E_IMAGE_NOT_FOUND",
          "カバー画像が見つかりません。画像を選択してください。",
        );
      }
      imagePath = cover;
    } else {
      throw new VisualizerJobError(
        "E_IMAGE_NOT_FOUND",
        "カバー画像が見つかりません。画像を選択してください。",
      );
    }

    if (job.canceled) {
      throw new VisualizerJobError("E_CANCELED", "生成をキャンセルしました。");
    }

    const args = [
      scriptPath,
      "-i",
      imagePath,
      "-a",
      audioPath,
      "-o",
      outputPath,
      "--size",
      String(VISUALIZER_OUTPUT_SIZE),
      "--fps",
      String(VISUALIZER_OUTPUT_FPS),
      "--crf",
      String(request.options.crf),
      "--crop-x",
      String(request.cropValues.cropX),
      "--crop-y",
      String(request.cropValues.cropY),
      "--crop-scale",
      String(request.cropValues.cropScale),
      "--device",
      request.options.useGpu === false ? "cpu" : "auto",
      "--json-progress",
      "--quiet",
      "--cancel-file",
      cancelFile,
      `--meta-title=${song.title}`,
      `--meta-artist=${song.author}`,
    ];
    if (request.options.durationSec !== null) {
      args.push("--duration", String(request.options.durationSec));
    }
    if (request.options.seed !== undefined) {
      args.push("--seed", String(request.options.seed));
    }
    if (request.options.themeColor) {
      args.push("--theme-color", request.options.themeColor);
    }
    if (request.options.intensity !== undefined) {
      args.push("--intensity", String(request.options.intensity));
    }

    debugLog(`[Visualizer] start job ${jobId} for ${song.id}`);
    const child = spawn(pythonPath, args, {
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
      },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    job.child = child;

    const timeoutMs =
      request.options.durationSec !== null
        ? Math.min(
            RENDER_TIMEOUT_MS,
            Math.max(10 * 60 * 1000, request.options.durationSec * 8 * 1000),
          )
        : RENDER_TIMEOUT_MS;

    job.timeout = setTimeout(() => {
      if (activeJob?.jobId !== jobId) return;
      job.timedOut = true;
      job.lastError = {
        code: "E_TIMEOUT",
        message: "生成がタイムアウトしました。",
      };
      try {
        fs.writeFileSync(cancelFile, "cancel");
      } catch {
        // ignore
      }
      job.forceKillTimer = setTimeout(() => killProcessTree(child), CANCEL_GRACE_MS);
      job.forceKillTimer.unref?.();
    }, timeoutMs);
    job.timeout.unref?.();

    return await new Promise<VisualizerStartResult>((resolve) => {
      let stdoutBuffer = "";
      let stderrTail = "";
      let settled = false;

      const finish = async (result: VisualizerStartResult) => {
        if (settled) return;
        settled = true;
        if (job.timeout) clearTimeout(job.timeout);
        if (job.forceKillTimer) clearTimeout(job.forceKillTimer);
        if (activeJob?.jobId === jobId) {
          activeJob = null;
        }
        await cleanupJobDir(tempDir);
        resolve(result);
      };

      child.stdout?.on("data", (data: Buffer) => {
        stdoutBuffer += data.toString("utf8");
        const lines = stdoutBuffer.split("\n");
        stdoutBuffer = lines.pop() ?? "";
        for (const line of lines) {
          parseProgressLine(line, job);
        }
      });

      child.stderr?.on("data", (data: Buffer) => {
        stderrTail += data.toString("utf8");
        if (stderrTail.length > 16_384) {
          stderrTail = stderrTail.slice(-16_384);
        }
      });

      child.on("error", (error) => {
        debugLog(`[Visualizer] spawn error: ${getErrorMessage(error)}`);
        void finish({
          success: false,
          code: "E_PYTHON_NOT_FOUND",
          error: `動画生成エンジンを起動できませんでした: ${getErrorMessage(error)}`,
        });
      });

      child.on("close", (code) => {
        if (stdoutBuffer.trim()) {
          parseProgressLine(stdoutBuffer, job);
        }
        if (job.timedOut) {
          void finish({
            success: false,
            code: "E_TIMEOUT",
            error: job.lastError?.message ?? "生成がタイムアウトしました。",
          });
          return;
        }
        if (job.canceled) {
          void finish({
            success: false,
            code: "E_CANCELED",
            error: "生成をキャンセルしました。",
          });
          return;
        }
        if (job.lastError?.code === "E_CANCELED") {
          void finish({
            success: false,
            code: "E_CANCELED",
            error: job.lastError.message ?? "生成をキャンセルしました。",
          });
          return;
        }
        if (code !== 0 || !fs.existsSync(outputPath)) {
          const isMissingCv2 =
            !job.lastError && /No module named ['"]cv2['"]/.test(stderrTail);
          const resolvedCode = isMissingCv2
            ? "E_CV2_NOT_FOUND"
            : job.lastError?.code || "E_INTERNAL";
          const message = isMissingCv2
            ? "画像処理ライブラリが見つかりません。アプリを再インストールしてください。"
            : job.lastError?.message ||
              stderrTail.trim().slice(-2000) ||
              "生成に失敗しました。";
          void finish({
            success: false,
            code: resolvedCode,
            error: message,
          });
          return;
        }

        void (async () => {
          try {
            const finalPath = await moveOutputToLibrary(outputPath, song.title);
            saveCrop(song.id, request.crop, request.options);
            const elapsedSec =
              Math.round(((Date.now() - startedAt) / 1000) * 10) / 10;
            await finish({
              success: true,
              outputPath: finalPath,
              seed: job.seed,
              elapsedSec,
            });
          } catch (error) {
            await finish({
              success: false,
              code: "E_OUTPUT_WRITE",
              error: `保存先に書き込めませんでした: ${getErrorMessage(error)}`,
            });
          }
        })();
      });
    });
  } catch (error) {
    if (activeJob?.jobId === jobId) {
      activeJob = null;
    }
    await cleanupJobDir(tempDir);
    return toStartResult(error);
  }
}

export function setupVisualizerHandlers(): void {
  ipcMain.handle(CHANNELS.VISUALIZER_PREPARE, async (_, rawInput: unknown) => {
    try {
      const { songId } = validateInput(
        visualizerPrepareSchema,
        rawInput,
        CHANNELS.VISUALIZER_PREPARE,
      );

      const song = await resolveSong(songId);
      if (!song) {
        return {
          success: false,
          code: "E_SONG_NOT_FOUND",
          error: "曲情報が見つかりません。同期してから再試行してください。",
        } satisfies VisualizerPrepareResult;
      }

      const { pythonPath, scriptPath } = resolvePythonPaths();
      const available = fs.existsSync(pythonPath) && fs.existsSync(scriptPath);

      let previewUrl: string | undefined;
      if (song.imageLocal) {
        previewUrl = toBadwaveUrl(song.imageLocal);
      } else if (song.imageUrl) {
        previewUrl = song.imageUrl;
      } else if (song.audioLocal) {
        try {
          const previewDir = getPreviewDir();
          await fs.promises.mkdir(previewDir, { recursive: true });
          const previewHash = crypto
            .createHash("sha256")
            .update(song.id)
            .digest("hex")
            .slice(0, 16);
          const cover = await extractEmbeddedCover(
            song.audioLocal,
            previewDir,
            `preview-${previewHash}`,
          );
          if (cover) {
            previewUrl = toBadwaveUrl(cover);
          }
        } catch (error) {
          debugLog(
            `[Visualizer] プレビュー画像の抽出に失敗: ${getErrorMessage(error)}`,
          );
        }
      }

      const saved = readSettings().songs?.[songId];
      return {
        success: true,
        previewUrl,
        audioAvailable: Boolean(
          song.audioLocal || song.audioUrl || song.videoLocal || song.videoUrl,
        ),
        needsImage: !previewUrl,
        savedCrop: saved
          ? {
              centerX: saved.centerX,
              centerY: saved.centerY,
              scale: saved.scale,
            }
          : undefined,
        savedOptions: saved?.options
          ? { ...saved.options, fps: VISUALIZER_OUTPUT_FPS }
          : undefined,
        defaultCrop: { centerX: 0.5, centerY: 0.5, scale: 1 },
        title: song.title,
        author: song.author,
        available,
        ...(available
          ? {}
          : {
              code: "E_PYTHON_NOT_FOUND",
              error: "動画生成エンジンが見つかりません。",
            }),
      } satisfies VisualizerPrepareResult;
    } catch (error) {
      return {
        success: false,
        code: "E_INVALID_INPUT",
        error: getErrorMessage(error, "入力が不正です"),
      } satisfies VisualizerPrepareResult;
    }
  });

  ipcMain.handle(CHANNELS.VISUALIZER_START, async (_, rawInput: unknown) => {
    try {
      const request = validateInput(
        visualizerStartSchema,
        rawInput,
        CHANNELS.VISUALIZER_START,
      );
      const song = await resolveSong(request.songId);
      if (!song) {
        return {
          success: false,
          code: "E_SONG_NOT_FOUND",
          error: "曲情報が見つかりません。",
        } satisfies VisualizerStartResult;
      }
      return await runVisualizerJob(song, {
        jobId: request.jobId,
        imageOverridePath: request.imageOverridePath,
        crop: request.crop,
        cropValues: request.cropValues,
        options: request.options as VisualizerOptions,
      });
    } catch (error) {
      return toStartResult(error);
    }
  });

  ipcMain.handle(CHANNELS.VISUALIZER_CANCEL, async (_, rawInput: unknown) => {
    try {
      const { jobId } = validateInput(
        visualizerCancelSchema,
        rawInput,
        CHANNELS.VISUALIZER_CANCEL,
      );
      const job = activeJob;
      if (!job || job.jobId !== jobId) {
        return { success: true };
      }

      job.canceled = true;
      const child = job.child;
      if (child) {
        try {
          fs.writeFileSync(job.cancelFile, "cancel");
        } catch {
          // ignore
        }
        job.forceKillTimer = setTimeout(() => {
          if (activeJob?.jobId === jobId) {
            killProcessTree(child);
          }
        }, CANCEL_GRACE_MS);
        job.forceKillTimer.unref?.();
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        code: "E_INVALID_INPUT",
        error: getErrorMessage(error, "入力が不正です"),
      };
    }
  });

  ipcMain.handle(
    CHANNELS.VISUALIZER_OPEN_OUTPUT,
    async (_, rawInput: unknown) => {
      try {
        const { outputPath, mode } = validateInput(
          visualizerOpenOutputSchema,
          rawInput,
          CHANNELS.VISUALIZER_OPEN_OUTPUT,
        );
        assertAllowedMediaPath(outputPath);
        if (path.extname(outputPath).toLowerCase() !== ".mp4") {
          return { success: false, error: "MP4ファイルのみ開けます。" };
        }
        if (!isPathInsideDirectory(outputPath, resolveOutputDir())) {
          return { success: false, error: "許可されていない出力パスです。" };
        }
        if (!fs.existsSync(outputPath)) {
          return { success: false, error: "出力ファイルが見つかりません。" };
        }
        if (mode === "play") {
          const openError = await shell.openPath(outputPath);
          if (openError) {
            return { success: false, error: openError };
          }
          return { success: true };
        }
        shell.showItemInFolder(outputPath);
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: getErrorMessage(error, "出力フォルダを開けませんでした"),
        };
      }
    },
  );

  ipcMain.handle(CHANNELS.VISUALIZER_SELECT_IMAGE, async () => {
    try {
      const result = await dialog.showOpenDialog({
        title: "ビジュアライザーの背景画像を選択",
        properties: ["openFile"],
        filters: [
          { name: "Images", extensions: ["jpg", "jpeg", "png", "webp"] },
        ],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return { canceled: true };
      }
      const selected = result.filePaths[0];
      assertAllowedMediaPath(selected);
      allowFile(selected);
      return {
        canceled: false,
        path: selected,
        previewUrl: toBadwaveUrl(selected),
      };
    } catch (error) {
      return {
        canceled: true,
        error: getErrorMessage(error, "画像を選択できませんでした"),
      };
    }
  });
}

/**
 * アプリ終了時などに実行中のビジュアライザープロセスを停止する。
 */
export function cleanupVisualizerProcesses(): void {
  clearAllowedFiles();
  const job = activeJob;
  if (job) {
    job.canceled = true;
    if (job.child) {
      try {
        fs.writeFileSync(job.cancelFile, "cancel");
      } catch {
        // ignore
      }
      killProcessTree(job.child);
    }
    if (job.timeout) clearTimeout(job.timeout);
    if (job.forceKillTimer) clearTimeout(job.forceKillTimer);
    activeJob = null;
    void cleanupJobDir(job.tempDir);
  }
  // プレビュー用の一時ファイルも掃除する
  try {
    fs.rmSync(getPreviewDir(), { recursive: true, force: true });
  } catch {
    // ignore
  }
}
