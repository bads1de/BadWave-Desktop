import "@testing-library/jest-dom";

// electron モジュールのモック
jest.mock("electron", () => ({
  app: {
    getPath: jest.fn().mockReturnValue("/tmp"),
    getAppPath: jest.fn().mockReturnValue("/tmp"),
    getVersion: jest.fn().mockReturnValue("0.1.0"),
  },
  ipcMain: {
    handle: jest.fn(),
    on: jest.fn(),
    removeListener: jest.fn(),
  },
  ipcRenderer: {
    invoke: jest.fn(),
    on: jest.fn(),
    removeListener: jest.fn(),
    send: jest.fn(),
  },
  contextBridge: {
    exposeInMainWorld: jest.fn(),
  },
  shell: {
    openExternal: jest.fn(),
  },
}));

// グローバルなモック設定

// navigator.onLine のモック
if (typeof navigator !== "undefined") {
  Object.defineProperty(navigator, "onLine", {
    writable: true,
    configurable: true,
    value: true,
  });
}

// atob / btoa のポリフィル
if (typeof global.atob === "undefined") {
  global.atob = (str: string) => Buffer.from(str, "base64").toString("binary");
}
if (typeof global.btoa === "undefined") {
  global.btoa = (str: string) => Buffer.from(str, "binary").toString("base64");
}

// window.electron のモック
const mockElectron = {
  appInfo: {
    getVersion: jest.fn().mockReturnValue("0.1.0"),
    isElectron: true,
    platform: "win32",
  },
  window: {
    minimize: jest.fn(),
    maximize: jest.fn(),
    close: jest.fn(),
  },
  store: {
    get: jest.fn(),
    set: jest.fn(),
  },
  media: {
    onMediaControl: jest.fn(),
  },
  ipc: {
    invoke: jest.fn(),
    on: jest.fn().mockReturnValue(() => {}),
    send: jest.fn(),
  },
  offline: {
    getSongs: jest.fn().mockResolvedValue([]),
    checkStatus: jest.fn().mockResolvedValue({ isDownloaded: false }),
    deleteSong: jest.fn().mockResolvedValue({ success: true }),
    downloadSong: jest.fn().mockResolvedValue({ success: true }),
  },
  dev: {
    toggleOfflineSimulation: jest.fn().mockResolvedValue({ isOffline: false }),
    getOfflineSimulationStatus: jest
      .fn()
      .mockResolvedValue({ isOffline: false }),
    setOfflineSimulation: jest.fn().mockResolvedValue({ isOffline: false }),
  },
  cache: {
    syncSongsMetadata: jest.fn().mockResolvedValue({ success: true, count: 0 }),
    syncPlaylists: jest.fn().mockResolvedValue({ success: true, count: 0 }),
    syncPlaylistSongs: jest.fn().mockResolvedValue({ success: true, count: 0 }),
    syncLikedSongs: jest.fn().mockResolvedValue({ success: true, count: 0 }),
    getCachedPlaylists: jest.fn().mockResolvedValue([]),
    getCachedLikedSongs: jest.fn().mockResolvedValue([]),
    getCachedPlaylistSongs: jest.fn().mockResolvedValue([]),
    // Added missing methods
    syncSpotlightsMetadata: jest
      .fn()
      .mockResolvedValue({ success: true, count: 0 }),
    syncSection: jest.fn().mockResolvedValue({ success: true, count: 0 }),
    getSectionData: jest.fn().mockResolvedValue([]),
    addLikedSong: jest.fn().mockResolvedValue({ success: true }),
    removeLikedSong: jest.fn().mockResolvedValue({ success: true }),
    getLikeStatus: jest.fn().mockResolvedValue({ isLiked: false }),
    addPlaylistSong: jest.fn().mockResolvedValue({ success: true }),
    removePlaylistSong: jest.fn().mockResolvedValue({ success: true }),
    getSongById: jest.fn().mockResolvedValue(null),
    getPlaylistById: jest.fn().mockResolvedValue(null),
    getSongsPaginated: jest.fn().mockResolvedValue([]),
    getSongsTotalCount: jest.fn().mockResolvedValue(0),
  },
  auth: {
    saveCachedUser: jest.fn().mockResolvedValue({ success: true }),
    getCachedUser: jest.fn().mockResolvedValue(null),
    clearCachedUser: jest.fn().mockResolvedValue({ success: true }),
  },
  visualizer: {
    prepare: jest.fn().mockResolvedValue({
      success: true,
      previewUrl: "https://example.com/cover.jpg",
      audioAvailable: true,
      needsImage: false,
      available: true,
      defaultCrop: { centerX: 0.5, centerY: 0.5, scale: 1 },
      title: "Test Song",
      author: "Test Artist",
    }),
    start: jest.fn().mockResolvedValue({
      success: false,
      code: "E_TEST",
      error: "test",
    }),
    cancel: jest.fn().mockResolvedValue({ success: true }),
    openOutput: jest.fn().mockResolvedValue({ success: true }) as jest.Mock,
    selectImage: jest.fn().mockResolvedValue({ canceled: true }),
    onProgress: jest.fn().mockReturnValue(() => {}),
  },
};

// @supabase/ssr のグローバルモック
jest.mock("@supabase/ssr", () => ({
  createServerClient: jest.fn(() => ({
    auth: {
      getUser: jest.fn().mockResolvedValue({ data: { user: null }, error: null }),
      getSession: jest.fn().mockResolvedValue({ data: { session: null }, error: null }),
      signOut: jest.fn().mockResolvedValue({ error: null }),
    },
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      insert: jest.fn().mockReturnThis(),
      update: jest.fn().mockReturnThis(),
      delete: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      neq: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      range: jest.fn().mockReturnThis(),
      single: jest.fn().mockResolvedValue({ data: null, error: null }),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
    })),
    rpc: jest.fn().mockResolvedValue({ data: null, error: null }),
    storage: {
      from: jest.fn(() => ({
        upload: jest.fn().mockResolvedValue({ data: null, error: null }),
        getPublicUrl: jest.fn().mockReturnValue({ data: { publicUrl: "https://example.com/test.mp3" } }),
        remove: jest.fn().mockResolvedValue({ data: null, error: null }),
      })),
    },
  })),
  createBrowserClient: jest.fn(() => ({
    auth: {
      getUser: jest.fn().mockResolvedValue({ data: { user: null }, error: null }),
      getSession: jest.fn().mockResolvedValue({ data: { session: null }, error: null }),
      signOut: jest.fn().mockResolvedValue({ error: null }),
    },
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      insert: jest.fn().mockReturnThis(),
      update: jest.fn().mockReturnThis(),
      delete: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      neq: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      range: jest.fn().mockReturnThis(),
      single: jest.fn().mockResolvedValue({ data: null, error: null }),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
    })),
    rpc: jest.fn().mockResolvedValue({ data: null, error: null }),
    storage: {
      from: jest.fn(() => ({
        upload: jest.fn().mockResolvedValue({ data: null, error: null }),
        getPublicUrl: jest.fn().mockReturnValue({ data: { publicUrl: "https://example.com/test.mp3" } }),
        remove: jest.fn().mockResolvedValue({ data: null, error: null }),
      })),
    },
  })),
  createRouteHandlerClient: jest.fn(() => ({
    auth: {
      getUser: jest.fn().mockResolvedValue({ data: { user: null }, error: null }),
      getSession: jest.fn().mockResolvedValue({ data: { session: null }, error: null }),
    },
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      insert: jest.fn().mockReturnThis(),
      update: jest.fn().mockReturnThis(),
      delete: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      neq: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      range: jest.fn().mockReturnThis(),
      single: jest.fn().mockResolvedValue({ data: null, error: null }),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
    })),
    rpc: jest.fn().mockResolvedValue({ data: null, error: null }),
  })),
}));

if (typeof window !== "undefined") {
  Object.defineProperty(window, "electron", {
    value: mockElectron,
    writable: true,
    configurable: true,
  });

  // matchMedia のモック
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: jest.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    })),
  });

  // ResizeObserver のモック
  global.ResizeObserver = jest.fn().mockImplementation(() => ({
    observe: jest.fn(),
    unobserve: jest.fn(),
    disconnect: jest.fn(),
  }));
}
