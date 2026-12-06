const fs = require("fs");
const path = require("path");
const { builtinModules } = require("module");

const NODE_BUILTINS = new Set(
  builtinModules.concat(builtinModules.map((m) => `node:${m}`)),
);

const IMPORT_RE =
  /(?:from\s+["']([^"']+)["']|import\s+["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)|import\(\s*["']([^"']+)["']\s*\))/g;

/**
 * 指定されたインポート文字列から npm パッケージ名を正規化して取り出す
 */
function extractPackageName(specifier) {
  if (
    !specifier ||
    specifier.startsWith(".") ||
    specifier.startsWith("@/") ||
    specifier === "electron" ||
    NODE_BUILTINS.has(specifier)
  ) {
    return null;
  }
  return specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : specifier.split("/")[0];
}

/**
 * electron/ 配下の TypeScript ソースから直接参照されている外部 npm パッケージを抽出する
 * @param {string} electronDir
 * @returns {Set<string>}
 */
function scanElectronExternalPackages(electronDir) {
  const packages = new Set();

  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
        const content = fs.readFileSync(fullPath, "utf8");
        for (const match of content.matchAll(IMPORT_RE)) {
          const specifier = match[1] || match[2] || match[3] || match[4];
          const pkg = extractPackageName(specifier);
          if (pkg) {
            packages.add(pkg);
          }
        }
      }
    }
  }

  walk(electronDir);
  return packages;
}

/**
 * Node のモジュール解決規則に従い、ネストされた node_modules を含めてパッケージディレクトリを解決する
 * @param {string} pkgName
 * @param {string} fromDir
 * @param {string} rootNodeModules
 * @returns {string | null}
 */
function resolvePackageDir(pkgName, fromDir, rootNodeModules) {
  let current = fromDir;
  const resolvedRoot = path.resolve(rootNodeModules);

  while (current) {
    const candidate = path.join(current, "node_modules", pkgName);
    if (fs.existsSync(path.join(candidate, "package.json"))) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current || path.resolve(current) === path.dirname(resolvedRoot)) {
      break;
    }
    current = parent;
  }

  const rootCandidate = path.join(resolvedRoot, pkgName);
  if (fs.existsSync(path.join(rootCandidate, "package.json"))) {
    return rootCandidate;
  }
  return null;
}

/**
 * 直接依存から推移的依存 (dependencies + 存在する optionalDependencies) を再帰収集し、
 * app.asar 内で保持すべきパッケージ名の Set を返す。
 *
 * app-builder-lib の computeNodeModuleFileSets はネストされた各 node_modules に
 * 対しても from = path.dirname(source) で `!node_modules/<pkg>{,/**\/*}` を評価するため、
 * ネスト側で解決されたパッケージ名も許可セットに含める必要がある。
 *
 * @param {string} projectRoot
 * @param {Iterable<string>} rootPackages
 * @returns {Set<string>}
 */
function collectTransitiveDependencies(projectRoot, rootPackages) {
  const rootNodeModules = path.join(projectRoot, "node_modules");
  const visitedDirs = new Set();
  const allowedPackages = new Set();
  const queue = [];

  for (const pkg of rootPackages) {
    queue.push({ pkgName: pkg, fromDir: projectRoot });
  }

  while (queue.length > 0) {
    const { pkgName, fromDir } = queue.shift();
    const pkgDir = resolvePackageDir(pkgName, fromDir, rootNodeModules);
    if (!pkgDir || visitedDirs.has(pkgDir)) {
      continue;
    }
    visitedDirs.add(pkgDir);
    allowedPackages.add(pkgName);

    const pkgJson = JSON.parse(
      fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"),
    );

    for (const dep of Object.keys(pkgJson.dependencies || {})) {
      queue.push({ pkgName: dep, fromDir: pkgDir });
    }
    for (const optDep of Object.keys(pkgJson.optionalDependencies || {})) {
      queue.push({ pkgName: optDep, fromDir: pkgDir });
    }
  }

  return allowedPackages;
}

/**
 * トップレベル node_modules 内の全パッケージ名 (@scope/pkg 含む) を列挙する
 * @param {string} rootNodeModules
 * @returns {string[]}
 */
function listTopLevelNodeModules(rootNodeModules) {
  if (!fs.existsSync(rootNodeModules)) return [];
  const names = [];

  for (const entry of fs.readdirSync(rootNodeModules, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(rootNodeModules, entry.name);
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;

    if (entry.name.startsWith("@")) {
      for (const sub of fs.readdirSync(fullPath, { withFileTypes: true })) {
        if (sub.name.startsWith(".")) continue;
        if (sub.isDirectory() || sub.isSymbolicLink()) {
          names.push(`${entry.name}/${sub.name}`);
        }
      }
    } else {
      names.push(entry.name);
    }
  }

  return names.sort();
}

/**
 * electron-builder v24 の files 設定用:
 * ランタイム必須パッケージ以外の node_modules とビルド用 C/TS ソースを除外する glob 配列を生成する
 *
 * 注意: drizzle-orm は sqlite-core 実行時に pg-core のモジュールを参照するため、
 * drizzle-orm 配下のサブディレクトリは除外しない。
 *
 * @param {string} projectRoot
 * @param {Set<string>} allowedPackageSet
 * @returns {string[]}
 */
function buildNodeModuleExclusions(projectRoot, allowedPackageSet) {
  const rootNodeModules = path.join(projectRoot, "node_modules");
  const allPackages = listTopLevelNodeModules(rootNodeModules);
  const exclusions = [];

  for (const pkg of allPackages) {
    if (!allowedPackageSet.has(pkg)) {
      exclusions.push(`!node_modules/${pkg}{,/**/*}`);
    }
  }

  // 必須パッケージ内のビルド時専用・ソース専用フォルダを安全に除外
  exclusions.push(
    "!node_modules/better-sqlite3/deps{,/**/*}",
    "!node_modules/better-sqlite3/src{,/**/*}",
    "!node_modules/zod/src{,/**/*}",
  );

  return exclusions;
}

module.exports = {
  scanElectronExternalPackages,
  resolvePackageDir,
  collectTransitiveDependencies,
  listTopLevelNodeModules,
  buildNodeModuleExclusions,
};
