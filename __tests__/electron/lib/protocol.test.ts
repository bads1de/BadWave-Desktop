import * as path from "path";
import { app, protocol } from "electron";
import store from "@/electron/lib/store";
import { serveLocalFile } from "@/electron/lib/local-file-handler";
import {
  allowDirectory,
  allowFile,
  clearAllowedFiles,
} from "@/electron/lib/allowed-directories";
import { ELECTRON_STORE_KEYS } from "@/electron/constants";

jest.mock("electron", () => ({
  app: {
    getPath: jest.fn((name: string) => {
      if (name === "userData") return "C:\\Users\\test\\AppData\\BadWave";
      if (name === "temp") return "C:\\tmp";
      return "C:\\tmp";
    }),
  },
  protocol: {
    registerSchemesAsPrivileged: jest.fn(),
    handle: jest.fn(),
  },
}));

jest.mock("@/electron/lib/store", () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
  },
}));

jest.mock("@/electron/lib/local-file-handler", () => ({
  serveLocalFile: jest.fn(),
}));

jest.mock("@/electron/lib/window-manager", () => ({
  sendToMainWindow: jest.fn(),
}));

describe("electron/lib/protocol", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearAllowedFiles?.();
    (store.get as jest.Mock).mockReturnValue(undefined);
    (app.getPath as jest.Mock).mockImplementation((name: string) => {
      if (name === "userData") return "C:\\Users\\test\\AppData\\BadWave";
      if (name === "temp") return "C:\\tmp";
      return "C:\\tmp";
    });
  });

  it("allows offline_storage, visualizer previews, allowed directories, savedLibrary, and approved single files only", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { isAllowedBadwaveFilePath } = require("@/electron/lib/protocol");

    const offlineSong = path.join(
      "C:\\Users\\test\\AppData\\BadWave",
      "offline_storage",
      "songs",
      "track.mp3",
    );
    const previewImg = path.join(
      "C:\\tmp",
      "badwave-visualizer",
      "previews",
      "preview-abc.png",
    );
    const allowedDirSong = path.join("C:\\MusicLibrary", "album", "song.flac");
    const savedLibrarySong = path.join("D:\\SavedMusic", "old-track.mp3");
    const approvedImage = path.join("E:\\Pictures", "cover.png");
    const forbiddenPath = path.join("C:\\Users\\test\\Documents", "private.mp3");

    allowDirectory("C:\\MusicLibrary");
    (store.get as jest.Mock).mockImplementation((key: string) => {
      if (key === ELECTRON_STORE_KEYS.MUSIC_LIBRARY) {
        return { directoryPath: "D:\\SavedMusic", files: {} };
      }
      return undefined;
    });
    allowFile(approvedImage);

    expect(isAllowedBadwaveFilePath(offlineSong)).toBe(true);
    expect(isAllowedBadwaveFilePath(previewImg)).toBe(true);
    expect(isAllowedBadwaveFilePath(allowedDirSong)).toBe(true);
    expect(isAllowedBadwaveFilePath(savedLibrarySong)).toBe(true);
    expect(isAllowedBadwaveFilePath(approvedImage)).toBe(true);
    expect(isAllowedBadwaveFilePath(forbiddenPath)).toBe(false);
    expect(
      isAllowedBadwaveFilePath("C:\\Users\\test\\AppData\\BadWave\\other.mp3"),
    ).toBe(false);
  });

  it("passes isAllowedBadwaveFilePath to serveLocalFile from registerProtocolHandlers", async () => {
    let handler: ((req: Request) => Promise<Response>) | undefined;
    (protocol.handle as jest.Mock).mockImplementation((_scheme, fn) => {
      handler = fn;
    });
    (serveLocalFile as jest.Mock).mockResolvedValue(
      new Response("ok", { status: 200 }),
    );

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const {
      registerProtocolHandlers,
      isAllowedBadwaveFilePath,
    } = require("@/electron/lib/protocol");
    registerProtocolHandlers();

    expect(handler).toBeDefined();
    await handler!(new Request("badwave://file/C%3A%2Ftmp%2Fbad.mp3"));

    expect(serveLocalFile).toHaveBeenCalledWith(
      expect.any(Request),
      expect.any(URL),
      { isPathAllowed: isAllowedBadwaveFilePath },
    );
  });
});
