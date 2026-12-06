const path = require("path");
const {
  scanElectronExternalPackages,
  collectTransitiveDependencies,
  buildNodeModuleExclusions,
} = require("./scripts/electron-builder-deps");

const PROJECT_ROOT = __dirname;
const electronDirectDeps = scanElectronExternalPackages(
  path.join(PROJECT_ROOT, "electron"),
);
const allowedPackageDeps = collectTransitiveDependencies(
  PROJECT_ROOT,
  electronDirectDeps,
);
const nodeModuleExclusions = buildNodeModuleExclusions(
  PROJECT_ROOT,
  allowedPackageDeps,
);

/**
 * electron-builder 設定（package.json#build と electron-builder.yml を一本化）
 * @type {import('electron-builder').Configuration}
 */
module.exports = {
  appId: "com.badwave.app",
  productName: "BadWave",
  copyright: "Copyright © 2024 BadWave",

  // 各プラットフォーム向け共通アイコン
  icon: "public/logo.png",

  // 配布時に同梱する Electron ロケールを限定して locales/ サイズを削減
  electronLanguages: ["ja", "en-US", "en"],

  asar: true,
  asarUnpack: ["**/*.node", "public/logo.png"],

  // メインプロセス必須ファイルとランタイム依存のみを app.asar へ収録
  files: [
    "electron/**/*.js",
    "electron/static/**/*",
    "!electron/**/*.ts",
    "!electron/**/*.d.ts",
    "!electron/**/*.js.map",
    "package.json",
    "public/logo.png",
    "public/mini-player.html",
    ...nodeModuleExclusions,
  ],

  // 外部リソース設定 - Standalone Next.js / Drizzle / Python
  extraResources: [
    {
      from: "drizzle",
      to: "drizzle",
    },
    {
      from: ".next/standalone",
      to: "standalone",
      filter: ["**/*"],
    },
    {
      from: ".next/static",
      to: "standalone/.next/static",
      filter: ["**/*"],
    },
    {
      from: "public",
      to: "standalone/public",
      filter: [
        "**/*",
        "!20edb87187fc6d4688bfc8fc5c826eea.jpg",
        "!site.png",
        "!next.svg",
        "!vercel.svg",
        "!logo.ico",
        "!logo.icns",
        "!mini-player.html",
        "!images/Loading.gif",
        "!images/Loading.jpg",
      ],
    },
    {
      from: "python-dist",
      to: "python",
      filter: ["**/*"],
    },
  ],

  // 公開設定
  publish: {
    provider: "github",
    releaseType: "draft",
  },

  // Windows向け設定
  win: {
    target: [
      {
        target: "nsis",
        arch: ["x64"],
      },
    ],
    icon: "public/logo.ico",
    fileAssociations: [
      {
        ext: "mp3",
        name: "MP3 Audio File",
        description: "BadWave Audio Player",
      },
      {
        ext: "wav",
        name: "WAV Audio File",
        description: "BadWave Audio Player",
      },
    ],
  },

  // Windows インストーラー設定
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    deleteAppDataOnUninstall: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: "BadWave",
  },

  // macOS向け設定
  mac: {
    target: [
      {
        target: "dmg",
        arch: ["universal"],
      },
    ],
    icon: "public/logo.icns",
    category: "public.app-category.music",
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: "build/entitlements.mac.plist",
    entitlementsInherit: "build/entitlements.mac.plist",
    fileAssociations: [
      {
        ext: "mp3",
        name: "MP3 Audio File",
        role: "Viewer",
      },
      {
        ext: "wav",
        name: "WAV Audio File",
        role: "Viewer",
      },
    ],
  },

  // macOS DMG設定
  dmg: {
    contents: [
      { x: 130, y: 220 },
      { x: 410, y: 220, type: "link", path: "/Applications" },
    ],
  },

  // Linux向け設定
  linux: {
    target: ["AppImage", "deb", "rpm"],
    icon: "public/logo.png",
    category: "Audio;Music;Player;AudioVideo",
    mimeTypes: ["audio/mpeg", "audio/wav"],
    desktop: {
      Name: "BadWave",
      Comment: "Music Player Application",
      Keywords: "Music;Player;Audio;",
      StartupNotify: true,
      StartupWMClass: "badwave",
    },
  },
};
