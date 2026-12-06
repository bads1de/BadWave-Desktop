import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const PROJECT_ROOT = path.resolve(__dirname, "../..");
const { FileMatcher } = require("app-builder-lib/out/fileMatcher");

describe("electron-builder-deps & electron-builder.config.js configuration", () => {
  it("electron/ から直接依存7パッケージを漏れなく抽出し、ビルトインや相対パスを含めない", () => {
    const {
      scanElectronExternalPackages,
    } = require("@/scripts/electron-builder-deps.js");

    const deps: Set<string> = scanElectronExternalPackages(
      path.join(PROJECT_ROOT, "electron"),
    );

    expect(Array.from(deps).sort()).toEqual([
      "better-sqlite3",
      "discord-rpc",
      "dotenv",
      "drizzle-orm",
      "electron-store",
      "music-metadata",
      "zod",
    ]);
  });

  it("side-effect import (import 'pkg') からも外部パッケージを抽出する", () => {
    const {
      scanElectronExternalPackages,
    } = require("@/scripts/electron-builder-deps.js");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "badwave-scan-"));
    try {
      fs.writeFileSync(
        path.join(tmpDir, "side-effect.ts"),
        'import "dotenv/config";\nimport "./local";\nimport "node:fs";\n',
      );
      const deps: Set<string> = scanElectronExternalPackages(tmpDir);
      expect(Array.from(deps).sort()).toEqual(["dotenv"]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("推移的依存を再帰解決し、ネスト依存解決と本番ランタイム外パッケージ除外が正しい", () => {
    const {
      scanElectronExternalPackages,
      collectTransitiveDependencies,
    } = require("@/scripts/electron-builder-deps.js");

    const rootDeps = scanElectronExternalPackages(
      path.join(PROJECT_ROOT, "electron"),
    );
    const allowed: Set<string> = collectTransitiveDependencies(
      PROJECT_ROOT,
      rootDeps,
    );

    // 必須の直接・推移的依存（ネスト node_modules 由来のパッケージ名を含む）が含まれること
    // ※ app-builder-lib はネストされた node_modules でも !node_modules/<pkg>{,/**/*} を評価するため、
    //   ajv / semver / ws / find-up / webidl-conversions 等も許可セットに含める必要がある
    for (const requiredPkg of [
      "better-sqlite3",
      "bindings",
      "file-uri-to-path",
      "discord-rpc",
      "dotenv",
      "drizzle-orm",
      "electron-store",
      "conf",
      "ajv-formats",
      "dot-prop",
      "music-metadata",
      "strtok3",
      "file-type",
      "zod",
      "ajv",
      "semver",
      "ws",
      "find-up",
      "webidl-conversions",
      "locate-path",
      "json-schema-traverse",
      "mimic-response",
      "strip-json-comments",
      "chownr",
    ]) {
      expect(allowed.has(requiredPkg)).toBe(true);
    }

    // レンダラー / Next.js / 開発依存が含まれないこと
    for (const unnecessaryPkg of [
      "next",
      "react",
      "react-dom",
      "@aws-sdk/client-s3",
      "framer-motion",
      "recharts",
      "lucide-react",
      "react-icons",
      "sharp",
      "@img/sharp-win32-x64",
    ]) {
      expect(allowed.has(unnecessaryPkg)).toBe(false);
    }
  });

  it("buildNodeModuleExclusions のパターンを app-builder-lib FileMatcher で評価すると不要パッケージのみ除外される", () => {
    const {
      scanElectronExternalPackages,
      collectTransitiveDependencies,
      buildNodeModuleExclusions,
    } = require("@/scripts/electron-builder-deps.js");

    const rootDeps = scanElectronExternalPackages(
      path.join(PROJECT_ROOT, "electron"),
    );
    const allowed = collectTransitiveDependencies(PROJECT_ROOT, rootDeps);
    const exclusions: string[] = buildNodeModuleExclusions(
      PROJECT_ROOT,
      allowed,
    );

    const matcher = new FileMatcher(
      PROJECT_ROOT,
      path.join(PROJECT_ROOT, "dist"),
      (s: string) => s,
      ["**/*", ...exclusions],
    );
    const filter = matcher.createFilter();
    const fakeFileStat = { isDirectory: () => false, isFile: () => true };

    // 除外されるべきファイル
    for (const rel of [
      "node_modules/next/package.json",
      "node_modules/react/index.js",
      "node_modules/@aws-sdk/client-s3/package.json",
      "node_modules/better-sqlite3/deps/sqlite3.c",
      "node_modules/zod/src/index.ts",
    ]) {
      expect(filter(path.join(PROJECT_ROOT, rel), fakeFileStat)).toBe(false);
    }

    // 包含されるべきファイル
    for (const rel of [
      "node_modules/better-sqlite3/build/Release/better_sqlite3.node",
      "node_modules/drizzle-orm/sqlite-core/index.cjs",
      "node_modules/drizzle-orm/pg-core/index.cjs",
      "node_modules/conf/node_modules/debounce-fn/index.js",
      "node_modules/conf/node_modules/ajv/dist/ajv.js",
      "node_modules/discord-rpc/node_modules/ws/index.js",
      "node_modules/music-metadata/lib/index.js",
      "node_modules/discord-rpc/src/index.js",
      "node_modules/zod/index.cjs",
      "node_modules/dotenv/lib/main.js",
    ]) {
      expect(filter(path.join(PROJECT_ROOT, rel), fakeFileStat)).toBe(true);
    }

    // app-builder-lib の computeNodeModuleFileSets() と同じく、ネスト親ディレクトリを from にした場合も
    // 必須のネスト依存が除外されないこと
    const nestedCases: Array<[string, string[]]> = [
      [
        path.join(PROJECT_ROOT, "node_modules", "conf"),
        ["node_modules/ajv/dist/ajv.js", "node_modules/semver/index.js"],
      ],
      [
        path.join(PROJECT_ROOT, "node_modules", "ajv-formats"),
        ["node_modules/ajv/dist/ajv.js"],
      ],
      [
        path.join(PROJECT_ROOT, "node_modules", "discord-rpc"),
        ["node_modules/ws/index.js"],
      ],
      [
        path.join(PROJECT_ROOT, "node_modules", "pkg-up"),
        ["node_modules/find-up/index.js"],
      ],
      [
        path.join(PROJECT_ROOT, "node_modules", "whatwg-url"),
        ["node_modules/webidl-conversions/lib/index.js"],
      ],
    ];

    for (const [nestedBase, relPaths] of nestedCases) {
      const nestedMatcher = new FileMatcher(
        nestedBase,
        path.join(PROJECT_ROOT, "dist"),
        (s: string) => s,
        ["**/*", ...exclusions],
      );
      const nestedFilter = nestedMatcher.createFilter();
      for (const rel of relPaths) {
        expect(nestedFilter(path.join(nestedBase, rel), fakeFileStat)).toBe(
          true,
        );
      }
    }
  });

  it("electron-builder.config.js が単一のビルド設定であり、asarUnpack・electronLanguages・最小files・extraResources除外を持つ", () => {
    const config = require("@/electron-builder.config.js");
    const pkgJson = JSON.parse(
      fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8"),
    );

    // 二重管理・旧設定ファイル名の禁止 (issue #6227)
    expect(pkgJson.build).toBeUndefined();
    expect(fs.existsSync(path.join(PROJECT_ROOT, "electron-builder.js"))).toBe(
      false,
    );
    expect(fs.existsSync(path.join(PROJECT_ROOT, "electron-builder.yml"))).toBe(
      false,
    );
    expect(pkgJson.scripts["package:electron"]).toContain(
      "--config electron-builder.config.js",
    );

    expect(config.asar).toBe(true);
    expect(config.asarUnpack).toEqual(
      expect.arrayContaining(["**/*.node", "public/logo.png"]),
    );
    expect(config.electronLanguages).toEqual(
      expect.arrayContaining(["ja", "en-US", "en"]),
    );

    expect(config.files).toEqual(
      expect.arrayContaining([
        "public/logo.png",
        "public/mini-player.html",
        "!electron/**/*.ts",
        "!electron/**/*.js.map",
      ]),
    );
    expect(config.files).not.toContain("public/**/*");

    const publicResource = config.extraResources.find(
      (r: { to?: string }) => r.to === "standalone/public",
    );
    expect(publicResource).toBeDefined();
    expect(publicResource.filter).toEqual(
      expect.arrayContaining([
        "!20edb87187fc6d4688bfc8fc5c826eea.jpg",
        "!site.png",
        "!next.svg",
        "!vercel.svg",
        "!logo.ico",
        "!logo.icns",
        "!mini-player.html",
        "!images/Loading.gif",
        "!images/Loading.jpg",
      ]),
    );
  });
});
