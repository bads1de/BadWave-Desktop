/**
 * Electron メインプロセス側のビジュアライザー IPC テスト。
 * 実プロセスは起動せず、Python/DB/FS をモックして入出力を検証する。
 */

import { EventEmitter } from "events";
import { app, dialog, ipcMain, shell } from "electron";
import { spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as mm from "music-metadata";
import store from "@/electron/lib/store";
import { sendToMainWindow } from "@/electron/lib/window-manager";
import { downloadToFile } from "@/electron/lib/download";
import { generateLocalSongId } from "@/electron/lib/song-id";
import { ELECTRON_STORE_KEYS } from "@/electron/constants";

jest.mock("electron", () => ({
  ipcMain: {
    handle: jest.fn(),
  },
  app: {
    isPackaged: false,
    getPath: jest.fn((name: string) => {
      if (name === "temp") return "C:\\tmp";
      if (name === "downloads") return "C:\\Users\\test\\Downloads";
      if (name === "videos") return "C:\\Users\\test\\Videos";
      return "C:\\tmp";
    }),
  },
  dialog: {
    showOpenDialog: jest.fn(),
  },
  shell: {
    showItemInFolder: jest.fn(),
    openPath: jest.fn().mockResolvedValue(""),
  },
}));

jest.mock("child_process", () => ({
  spawn: jest.fn(),
}));

jest.mock("fs", () => ({
  existsSync: jest.fn(),
  statSync: jest.fn(),
  writeFileSync: jest.fn(),
  rmSync: jest.fn(),
  promises: {
    mkdir: jest.fn().mockResolvedValue(undefined),
    unlink: jest.fn().mockResolvedValue(undefined),
    stat: jest.fn().mockResolvedValue({ size: 1024 }),
    rm: jest.fn().mockResolvedValue(undefined),
    rename: jest.fn().mockResolvedValue(undefined),
    copyFile: jest.fn().mockResolvedValue(undefined),
    writeFile: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock("music-metadata", () => ({
  parseFile: jest.fn(),
}));

jest.mock("@/electron/db/client", () => ({
  getDb: jest.fn(),
}));

jest.mock("@/electron/lib/store", () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    set: jest.fn(),
  },
}));

jest.mock("@/electron/lib/window-manager", () => ({
  sendToMainWindow: jest.fn(),
}));

jest.mock("@/electron/lib/download", () => ({
  downloadToFile: jest.fn().mockResolvedValue(undefined),
}));

interface MockChildProcess extends EventEmitter {
  pid: number;
  stdout: EventEmitter;
  stderr: EventEmitter;
  kill: jest.Mock;
}

function createMockChild(pid = 12345): MockChildProcess {
  const child = new EventEmitter() as MockChildProcess;
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = jest.fn();
  return child;
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const baseStartPayload = {
  jobId: "job-1",
  songId: "song-1",
  crop: { centerX: 0.5, centerY: 0.5, scale: 1 },
  cropValues: { cropX: 0.5, cropY: 0.5, cropScale: 1 },
  options: {
    size: 552 as const,
    fps: 24 as const,
    durationSec: 30,
    crf: 18,
    useGpu: true,
  },
};

describe("IPC: Visualizer", () => {
  let handlers: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  const db = {
    query: {
      songs: {
        findFirst: jest.fn(),
      },
    },
  };

  const invoke = async (channel: string, ...args: unknown[]) => {
    const handler = handlers[channel];
    if (!handler) throw new Error(`No handler registered for ${channel}`);
    return handler({}, ...args);
  };

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const visualizerModule = require("@/electron/ipc/visualizer") as typeof import("@/electron/ipc/visualizer");

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
    handlers = {};
    (ipcMain.handle as jest.Mock).mockImplementation((channel, listener) => {
      handlers[channel] = listener;
    });
    (app.getPath as jest.Mock).mockImplementation((name: string) => {
      if (name === "temp") return "C:\\tmp";
      if (name === "downloads") return "C:\\Users\\test\\Downloads";
      if (name === "videos") return "C:\\Users\\test\\Videos";
      return "C:\\tmp";
    });
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getDb } = require("@/electron/db/client");
    (getDb as jest.Mock).mockReturnValue(db);
    db.query.songs.findFirst.mockResolvedValue({
      id: "song-1",
      title: "Test Song",
      author: "Test Artist",
      songPath: null,
      originalSongPath: "https://example.com/song.mp3",
      imagePath: null,
      originalImagePath: "https://example.com/cover.jpg",
      videoPath: null,
      originalVideoPath: null,
    });
    (fs.existsSync as jest.Mock).mockImplementation((filePath: string) => {
      const p = String(filePath);
      if (p.includes("BadWave Visualizer")) return false;
      return (
        p.includes("python") ||
        p.includes("music_visualizer") ||
        p.includes("render.mp4")
      );
    });
    (fs.statSync as jest.Mock).mockReturnValue({ isFile: () => true });
    (fs.promises.stat as jest.Mock).mockResolvedValue({ size: 1024 });
    (fs.promises.rename as jest.Mock).mockResolvedValue(undefined);
    (downloadToFile as jest.Mock).mockResolvedValue(undefined);
    (store.get as jest.Mock).mockReturnValue(undefined);
    (shell.openPath as jest.Mock).mockResolvedValue("");

    visualizerModule.setupVisualizerHandlers();
  });

  afterEach(() => {
    visualizerModule.cleanupVisualizerProcesses();
    jest.useRealTimers();
  });

  describe("prepare", () => {
    it("returns a remote preview, default crop, and savedOptions when present", async () => {
      (store.get as jest.Mock).mockReturnValue({
        songs: {
          "song-1": {
            centerX: 0.3,
            centerY: 0.5,
            scale: 0.8,
            options: { fps: 30, crf: 20, durationSec: 60 },
          },
        },
      });

      const result = await invoke("visualizer:prepare", { songId: "song-1" });

      expect(result).toMatchObject({
        success: true,
        previewUrl: "https://example.com/cover.jpg",
        audioAvailable: true,
        needsImage: false,
        available: true,
        title: "Test Song",
        author: "Test Artist",
        savedCrop: { centerX: 0.3, centerY: 0.5, scale: 0.8 },
        savedOptions: { fps: 24, crf: 20, durationSec: 60 },
        defaultCrop: { centerX: 0.5, centerY: 0.5, scale: 1 },
      });
    });

    it("extracts embedded front cover for local song", async () => {
      const localPath = "C:\\Music\\track.mp3";
      const localId = generateLocalSongId(localPath);
      (fs.existsSync as jest.Mock).mockImplementation((filePath: string) => {
        const p = String(filePath);
        return p.includes("python") || p.includes("music_visualizer") || p === localPath;
      });
      (mm.parseFile as jest.Mock).mockResolvedValue({
        common: {
          title: "Local Track",
          artist: "Local Artist",
          picture: [
            {
              type: "Cover (back)",
              format: "image/jpeg",
              data: Uint8Array.from([1, 2, 3]),
            },
            {
              type: "Cover (front)",
              format: "image/png",
              data: Uint8Array.from([4, 5, 6]),
            },
          ],
        },
      });

      const result = (await invoke("visualizer:prepare", {
        songId: localId,
      })) as Record<string, unknown>;

      expect(result).toMatchObject({
        success: true,
        audioAvailable: true,
        needsImage: false,
        title: "Local Track",
        author: "Local Artist",
      });
      expect(String(result.previewUrl)).toMatch(/^badwave:\/\/file\/.*\.png$/);
      expect(fs.promises.writeFile).toHaveBeenCalledWith(
        expect.stringMatching(/previews[\\/]preview-[0-9a-f]{16}\.png$/),
        expect.any(Buffer),
      );
    });

    it("uses short hashed preview filenames even for very long local paths", async () => {
      const longPath = `C:\\Music\\${"a".repeat(200)}\\track.mp3`;
      const localId = generateLocalSongId(longPath);
      (fs.existsSync as jest.Mock).mockImplementation((filePath: string) => {
        const p = String(filePath);
        return p.includes("python") || p.includes("music_visualizer") || p === longPath;
      });
      (mm.parseFile as jest.Mock).mockResolvedValue({
        common: {
          title: "Long Path Track",
          artist: "Artist",
          picture: [
            {
              type: "Cover (front)",
              format: "image/png",
              data: Uint8Array.from([1, 2, 3]),
            },
          ],
        },
      });

      const result = (await invoke("visualizer:prepare", {
        songId: localId,
      })) as Record<string, unknown>;

      expect(result.success).toBe(true);
      const writtenPath = (fs.promises.writeFile as jest.Mock).mock.calls[0][0] as string;
      expect(path.basename(writtenPath)).toMatch(/^preview-[0-9a-f]{16}\.png$/);
    });

    it("returns E_INVALID_INPUT on invalid prepare payload without throwing", async () => {
      const result = await invoke("visualizer:prepare", { songId: "" });
      expect(result).toMatchObject({
        success: false,
        code: "E_INVALID_INPUT",
      });
    });

    it("returns E_SONG_NOT_FOUND when song is missing", async () => {
      db.query.songs.findFirst.mockResolvedValue(null);
      const result = await invoke("visualizer:prepare", { songId: "missing-1" });
      expect(result).toMatchObject({
        success: false,
        code: "E_SONG_NOT_FOUND",
      });
    });

    it("reports available: false with E_PYTHON_NOT_FOUND when engine is missing", async () => {
      (fs.existsSync as jest.Mock).mockReturnValue(false);
      const result = await invoke("visualizer:prepare", { songId: "song-1" });
      expect(result).toMatchObject({
        success: true,
        available: false,
        code: "E_PYTHON_NOT_FOUND",
      });
    });
  });

  describe("start", () => {
    it("returns E_PYTHON_NOT_FOUND when the engine is missing", async () => {
      (fs.existsSync as jest.Mock).mockReturnValue(false);
      const result = await invoke("visualizer:start", baseStartPayload);
      expect(result).toMatchObject({
        success: false,
        code: "E_PYTHON_NOT_FOUND",
      });
    });

    it("rejects an invalid resolution", async () => {
      const result = await invoke("visualizer:start", {
        ...baseStartPayload,
        options: { ...baseStartPayload.options, size: 720 },
      });
      expect(result).toMatchObject({ success: false });
    });

    it("rejects non-24 fps", async () => {
      const result = await invoke("visualizer:start", {
        ...baseStartPayload,
        options: { ...baseStartPayload.options, fps: 30 },
      });
      expect(result).toMatchObject({ success: false });
    });

    it("spawns python with expected args/env, streams NDJSON chunks, moves output, and saves settings", async () => {
      const child = createMockChild();
      (spawn as jest.Mock).mockReturnValue(child);

      const startPromise = invoke("visualizer:start", {
        ...baseStartPayload,
        options: {
          size: 552,
          fps: 24,
          durationSec: 60,
          crf: 20,
          seed: 999,
          themeColor: "#AABBCC",
          intensity: 1.2,
          useGpu: false,
        },
      });

      // downloadToFile 完了後に spawn されるまで待つ
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));

      expect(spawn).toHaveBeenCalledTimes(1);
      const [, spawnArgs, spawnOpts] = (spawn as jest.Mock).mock.calls[0];
      expect(spawnArgs).toEqual(
        expect.arrayContaining([
          "--size",
          "552",
          "--fps",
          "24",
          "--crf",
          "20",
          "--crop-x",
          "0.5",
          "--crop-y",
          "0.5",
          "--crop-scale",
          "1",
          "--device",
          "cpu",
          "--json-progress",
          "--quiet",
          "--duration",
          "60",
          "--seed",
          "999",
          "--theme-color",
          "#AABBCC",
          "--intensity",
          "1.2",
          "--meta-title=Test Song",
          "--meta-artist=Test Artist",
        ]),
      );
      expect(spawnOpts.env).toMatchObject({
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
      });

      // チャンク分割された NDJSON と非 JSON 行
      child.stdout.emit(
        "data",
        Buffer.from('{"type":"phase","phase":"analyze","message":"音声解析中"}\n{"type":"pro', "utf8"),
      );
      child.stdout.emit(
        "data",
        Buffer.from('gress","phase":"render","current":10,"total":20,"percent":50}\nnon-json log\n{"type":"done","seed":999}\n', "utf8"),
      );
      child.emit("close", 0);

      const result = (await startPromise) as Record<string, unknown>;
      expect(result.success).toBe(true);
      expect(result.seed).toBe(999);
      expect(typeof result.elapsedSec).toBe("number");
      expect(String(result.outputPath)).toMatch(
        /BadWave Visualizer.*_visualizer_\d{8}-\d{6}\.mp4$/,
      );
      expect(sendToMainWindow).toHaveBeenCalledWith(
        "visualizer:progress",
        expect.objectContaining({ songId: "song-1", jobId: "job-1", phase: "analyze" }),
      );
      expect(sendToMainWindow).toHaveBeenCalledWith(
        "visualizer:progress",
        expect.objectContaining({ songId: "song-1", jobId: "job-1", phase: "render", percent: 50 }),
      );
      expect(store.set).toHaveBeenCalledWith(
        ELECTRON_STORE_KEYS.VISUALIZER_SETTINGS,
        expect.objectContaining({
          songs: expect.objectContaining({
            "song-1": expect.objectContaining({
              centerX: 0.5,
              centerY: 0.5,
              scale: 1,
            }),
          }),
        }),
      );
    });

    it("falls back to copyFile + unlink on EXDEV and uses videos dir when downloads throws", async () => {
      (app.getPath as jest.Mock).mockImplementation((name: string) => {
        if (name === "downloads") throw new Error("no downloads");
        if (name === "videos") return "C:\\Users\\test\\Videos";
        return "C:\\tmp";
      });
      const exdev = Object.assign(new Error("EXDEV"), { code: "EXDEV" });
      (fs.promises.rename as jest.Mock).mockRejectedValueOnce(exdev);

      const child = createMockChild();
      (spawn as jest.Mock).mockReturnValue(child);

      const startPromise = invoke("visualizer:start", baseStartPayload);
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      child.emit("close", 0);

      const result = (await startPromise) as Record<string, unknown>;
      expect(result.success).toBe(true);
      expect(String(result.outputPath)).toContain(path.join("C:\\Users\\test\\Videos", "BadWave Visualizer"));
      expect(fs.promises.copyFile).toHaveBeenCalled();
      expect(fs.promises.unlink).toHaveBeenCalled();
    });

    it("returns E_BUSY when a second job starts during staging", async () => {
      const deferred = createDeferred();
      (downloadToFile as jest.Mock).mockReturnValueOnce(deferred.promise);

      const firstPromise = invoke("visualizer:start", {
        ...baseStartPayload,
        jobId: "job-first",
      });
      // 1つ目がステージング中（await 中）に2つ目を呼ぶ
      const secondResult = await invoke("visualizer:start", {
        ...baseStartPayload,
        jobId: "job-second",
      });
      expect(secondResult).toMatchObject({
        success: false,
        code: "E_BUSY",
      });

      // 1つ目をキャンセルして綺麗に終わらせる
      await invoke("visualizer:cancel", { jobId: "job-first" });
      deferred.resolve();
      const firstResult = await firstPromise;
      expect(firstResult).toMatchObject({
        success: false,
        code: "E_CANCELED",
      });
      expect(spawn).not.toHaveBeenCalled();
    });

    it("cancels an active python process, writes cancel file, and cleans temp dir", async () => {
      const child = createMockChild();
      (spawn as jest.Mock).mockReturnValue(child);

      const startPromise = invoke("visualizer:start", baseStartPayload);
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));

      const cancelRes = await invoke("visualizer:cancel", { jobId: "job-1" });
      expect(cancelRes).toEqual({ success: true });
      expect(fs.writeFileSync).toHaveBeenCalledWith(
        expect.stringMatching(/cancel$/),
        "cancel",
      );

      child.emit("close", 1);
      const result = await startPromise;
      expect(result).toMatchObject({
        success: false,
        code: "E_CANCELED",
      });
      expect(fs.promises.rm).toHaveBeenCalledWith(
        expect.stringContaining("job-1"),
        { recursive: true, force: true },
      );
    });

    it("returns E_CV2_NOT_FOUND when stderr reports missing cv2 module", async () => {
      const child = createMockChild();
      (spawn as jest.Mock).mockReturnValue(child);

      const startPromise = invoke("visualizer:start", baseStartPayload);
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));

      child.stderr.emit(
        "data",
        Buffer.from("ModuleNotFoundError: No module named 'cv2'\n", "utf8"),
      );
      child.emit("close", 1);

      const result = await startPromise;
      expect(result).toMatchObject({
        success: false,
        code: "E_CV2_NOT_FOUND",
      });
    });

    it("returns E_AUDIO_NOT_FOUND when remote audio download fails", async () => {
      (downloadToFile as jest.Mock).mockRejectedValueOnce(new Error("404"));
      const result = await invoke("visualizer:start", baseStartPayload);
      expect(result).toMatchObject({
        success: false,
        code: "E_AUDIO_NOT_FOUND",
      });
    });

    it("returns E_IMAGE_NOT_FOUND when remote image download fails", async () => {
      (downloadToFile as jest.Mock)
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error("404"));
      const result = await invoke("visualizer:start", baseStartPayload);
      expect(result).toMatchObject({
        success: false,
        code: "E_IMAGE_NOT_FOUND",
      });
    });

    it("passes dash-prefixed title and artist safely via = syntax", async () => {
      db.query.songs.findFirst.mockResolvedValue({
        id: "song-dash",
        title: "-Zero-",
        author: "--Band--",
        songPath: null,
        originalSongPath: "https://example.com/song.mp3",
        imagePath: null,
        originalImagePath: "https://example.com/cover.jpg",
        videoPath: null,
        originalVideoPath: null,
      });
      const child = createMockChild();
      (spawn as jest.Mock).mockReturnValue(child);

      const startPromise = invoke("visualizer:start", {
        ...baseStartPayload,
        songId: "song-dash",
      });
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      const [, spawnArgs] = (spawn as jest.Mock).mock.calls[0];
      expect(spawnArgs).toEqual(
        expect.arrayContaining([
          "--meta-title=-Zero-",
          "--meta-artist=--Band--",
        ]),
      );
      child.emit("close", 0);
      const result = await startPromise;
      expect(result).toMatchObject({ success: true });
    });

    it("times out with E_TIMEOUT even if python emits E_CANCELED after timeout", async () => {
      jest.useFakeTimers();
      const child = createMockChild();
      (spawn as jest.Mock).mockReturnValue(child);

      const startPromise = invoke("visualizer:start", baseStartPayload);
      // ステージングの非同期マイクロタスクを進める
      for (let i = 0; i < 20; i += 1) {
        await Promise.resolve();
      }

      // 10分 (600,000ms) を進めてタイムアウトを発火
      jest.advanceTimersByTime(600_000);
      // Python が cancel ファイルを検知して E_CANCELED を出力して終了するケースを再現
      child.stdout.emit(
        "data",
        Buffer.from('{"type":"error","code":"E_CANCELED","message":"生成をキャンセルしました。"}\n', "utf8"),
      );
      child.emit("close", 1);

      const result = await startPromise;
      expect(result).toMatchObject({
        success: false,
        code: "E_TIMEOUT",
      });
    });

    it("passes maxBytes to downloadToFile during remote staging", async () => {
      const child = createMockChild();
      (spawn as jest.Mock).mockReturnValue(child);

      const startPromise = invoke("visualizer:start", baseStartPayload);
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));

      expect(downloadToFile).toHaveBeenCalledWith(
        "https://example.com/song.mp3",
        expect.any(String),
        expect.objectContaining({ maxBytes: expect.any(Number) }),
      );
      expect(downloadToFile).toHaveBeenCalledWith(
        "https://example.com/cover.jpg",
        expect.any(String),
        expect.objectContaining({ maxBytes: expect.any(Number) }),
      );

      child.emit("close", 0);
      await startPromise;
    });

    it("rejects unapproved imageOverridePath and allows path returned by selectImage", async () => {
      const overridePath = "C:\\Images\\override.png";
      (fs.existsSync as jest.Mock).mockImplementation((filePath: string) => {
        const p = String(filePath);
        return (
          p.includes("python") ||
          p.includes("music_visualizer") ||
          p.includes("render.mp4") ||
          p === overridePath
        );
      });

      const rejected = await invoke("visualizer:start", {
        ...baseStartPayload,
        imageOverridePath: overridePath,
      });
      expect(rejected).toMatchObject({
        success: false,
        code: "E_IMAGE_NOT_FOUND",
      });

      (dialog.showOpenDialog as jest.Mock).mockResolvedValueOnce({
        canceled: false,
        filePaths: [overridePath],
      });
      const selected = await invoke("visualizer:select-image");
      expect(selected).toMatchObject({ canceled: false, path: overridePath });

      const child = createMockChild();
      (spawn as jest.Mock).mockReturnValue(child);
      const startPromise = invoke("visualizer:start", {
        ...baseStartPayload,
        imageOverridePath: overridePath,
      });
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      child.emit("close", 0);
      const allowed = await startPromise;
      expect(allowed).toMatchObject({ success: true });
    });
  });

  describe("cancel / openOutput / selectImage / cleanup", () => {
    it("cancel without an active job is a no-op", async () => {
      const result = await invoke("visualizer:cancel", { jobId: "job-1" });
      expect(result).toEqual({ success: true });
    });

    it("cancel returns E_INVALID_INPUT on invalid payload without throwing", async () => {
      const result = await invoke("visualizer:cancel", { jobId: "" });
      expect(result).toMatchObject({
        success: false,
        code: "E_INVALID_INPUT",
      });
    });

    it("openOutput opens folder by default and opens file when mode is play", async () => {
      const outPath = "C:\\Users\\test\\Downloads\\BadWave Visualizer\\out.mp4";
      (fs.existsSync as jest.Mock).mockImplementation((p: string) => p === outPath);

      const folderRes = await invoke("visualizer:open-output", { outputPath: outPath });
      expect(folderRes).toEqual({ success: true });
      expect(shell.showItemInFolder).toHaveBeenCalledWith(outPath);

      const playRes = await invoke("visualizer:open-output", {
        outputPath: outPath,
        mode: "play",
      });
      expect(playRes).toEqual({ success: true });
      expect(shell.openPath).toHaveBeenCalledWith(outPath);

      (shell.openPath as jest.Mock).mockResolvedValueOnce("No application");
      const playErrRes = await invoke("visualizer:open-output", {
        outputPath: outPath,
        mode: "play",
      });
      expect(playErrRes).toEqual({ success: false, error: "No application" });
    });

    it("openOutput rejects traversal paths and non-mp4 extensions", async () => {
      const traversalRes = await invoke("visualizer:open-output", {
        outputPath: "C:\\tmp\\..\\secret.mp4",
      });
      expect(traversalRes).toMatchObject({ success: false });

      const nonMp4Path = "C:\\Users\\test\\Music\\track.mp3";
      (fs.existsSync as jest.Mock).mockImplementation((p: string) => p === nonMp4Path);
      const nonMp4Res = await invoke("visualizer:open-output", {
        outputPath: nonMp4Path,
        mode: "play",
      });
      expect(nonMp4Res).toMatchObject({ success: false });
      expect(shell.openPath).not.toHaveBeenCalled();

      const outsideMp4Path = "C:\\Users\\test\\Desktop\\outside.mp4";
      (fs.existsSync as jest.Mock).mockImplementation(
        (p: string) => p === outsideMp4Path,
      );
      const outsideRes = await invoke("visualizer:open-output", {
        outputPath: outsideMp4Path,
        mode: "play",
      });
      expect(outsideRes).toMatchObject({ success: false });
      expect(shell.openPath).not.toHaveBeenCalled();
      expect(shell.showItemInFolder).not.toHaveBeenCalled();
    });

    it("selectImage returns selected path and badwave URL or canceled", async () => {
      (dialog.showOpenDialog as jest.Mock).mockResolvedValueOnce({
        canceled: false,
        filePaths: ["C:\\Images\\cover.png"],
      });
      const selected = await invoke("visualizer:select-image");
      expect(selected).toMatchObject({
        canceled: false,
        path: "C:\\Images\\cover.png",
        previewUrl: expect.stringMatching(/^badwave:\/\/file\//),
      });

      (dialog.showOpenDialog as jest.Mock).mockResolvedValueOnce({
        canceled: true,
        filePaths: [],
      });
      const canceled = await invoke("visualizer:select-image");
      expect(canceled).toEqual({ canceled: true });
    });

    it("cleanupVisualizerProcesses uses temp path and cleans previews", () => {
      visualizerModule.cleanupVisualizerProcesses();
      expect(app.getPath).toHaveBeenCalledWith("temp");
      expect(fs.rmSync).toHaveBeenCalledWith(
        expect.stringContaining("previews"),
        { recursive: true, force: true },
      );
    });
  });
});
