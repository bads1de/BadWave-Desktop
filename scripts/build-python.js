/**
 * Embedded Python ビルドスクリプト
 *
 * このスクリプトは以下を行います:
 * 1. Python Embedded をダウンロード (まだ存在しない場合)
 * 2. 必要なパッケージをインストール
 * 3. Python スクリプトをコピー
 * 4. python-dist フォルダに配布用の Python 環境を作成
 */

const fs = require("fs");
const path = require("path");
const https = require("https");
const { spawnSync } = require("child_process");
const { createWriteStream } = require("fs");

// 設定
const PYTHON_VERSION = "3.11.9";
const PYTHON_EMBEDDED_URL = `https://www.python.org/ftp/python/${PYTHON_VERSION}/python-${PYTHON_VERSION}-embed-amd64.zip`;
const GET_PIP_URL = "https://bootstrap.pypa.io/get-pip.py";

const ROOT_DIR = path.join(__dirname, "..");
const PYTHON_DIR = path.join(ROOT_DIR, "python");
const PYTHON_DIST_DIR = path.join(ROOT_DIR, "python-dist");
const EMBED_CACHE_DIR = path.join(ROOT_DIR, ".cache", "python-embed");

// ヘルパー関数
function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    console.log(`[Download] ${url}`);
    const file = createWriteStream(dest);
    https
      .get(url, (response) => {
        if (response.statusCode === 302 || response.statusCode === 301) {
          // リダイレクト対応
          downloadFile(response.headers.location, dest)
            .then(resolve)
            .catch(reject);
          return;
        }
        response.pipe(file);
        file.on("finish", () => {
          file.close();
          resolve();
        });
      })
      .on("error", (err) => {
        fs.unlink(dest, () => {});
        reject(err);
      });
  });
}

/**
 * Windows 環境で Git for Windows 等の GNU tar と衝突しないよう、
 * zip 展開に対応した Windows 標準の System32\tar.exe (bsdtar) を優先解決する
 */
function resolveTarExecutable(
  platform = process.platform,
  systemRoot = process.env.SystemRoot,
  existsSync = fs.existsSync,
) {
  if (platform === "win32" && systemRoot) {
    const systemTar = path.join(systemRoot, "System32", "tar.exe");
    if (existsSync(systemTar)) {
      return systemTar;
    }
  }
  return "tar";
}

function extractZip(zipPath, destDir) {
  console.log(`[Extract] ${zipPath} -> ${destDir}`);
  const result = spawnSync(resolveTarExecutable(), ["-xf", zipPath, "-C", destDir], {
    stdio: "inherit",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`tar による展開が失敗しました (exit code: ${result.status})`);
  }
}

function getDirSize(dir) {
  if (!fs.existsSync(dir)) return 0;
  let totalSize = 0;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      totalSize += getDirSize(fullPath);
    } else {
      totalSize += fs.statSync(fullPath).size;
    }
  }
  return totalSize;
}

function countTree(dir) {
  let files = 0;
  let dirs = 1;
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = countTree(fullPath);
      files += sub.files;
      dirs += sub.dirs;
      bytes += sub.bytes;
    } else {
      files += 1;
      bytes += fs.statSync(fullPath).size;
    }
  }
  return { files, dirs, bytes };
}

/**
 * 配布用 Python 環境から不要なファイルを削除してサイズを削減する
 *
 * 【重要】*.dist-info は絶対に削除しないこと:
 * audio-separator が実行時に importlib.metadata.distribution("audio-separator") を
 * 呼び出してバージョン情報を取得するため、削除するとクラッシュ・DirectML 無効化につながる。
 */
function cleanupPythonDist(pythonDistDir) {
  const stats = { removedFiles: 0, removedDirs: 0, freedBytes: 0 };
  if (!pythonDistDir || !fs.existsSync(pythonDistDir)) {
    return stats;
  }

  const removeDirectory = (dirPath) => {
    if (!fs.existsSync(dirPath)) return;
    const counted = countTree(dirPath);
    fs.rmSync(dirPath, { recursive: true, force: true });
    stats.removedFiles += counted.files;
    stats.removedDirs += counted.dirs;
    stats.freedBytes += counted.bytes;
  };

  const removeFile = (filePath) => {
    const sz = fs.statSync(filePath).size;
    fs.unlinkSync(filePath);
    stats.removedFiles += 1;
    stats.freedBytes += sz;
  };

  const sitePackagesDir = path.join(pythonDistDir, "Lib", "site-packages");

  // 1. 配布時に不要な CLI スクリプト群 (Scripts/) と開発向けパッケージ (pip, torch/include) を削除
  removeDirectory(path.join(pythonDistDir, "Scripts"));
  removeDirectory(path.join(sitePackagesDir, "pip"));
  removeDirectory(path.join(sitePackagesDir, "torch", "include"));

  // 2. pythonDistDir 全体から __pycache__ と *.lib / *.pyc / *.pyo を削除し、
  //    Lib/site-packages 配下では完全一致 "tests" / "test" ディレクトリを削除する
  //    （※ testing / _testutils / *.dist-info は保護する）
  const walkAndClean = (currentDir, insideSitePackages) => {
    if (!fs.existsSync(currentDir)) return;
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        // *.dist-info はメタデータ参照のため絶対保護
        if (entry.name.endsWith(".dist-info")) {
          continue;
        }
        const isSitePackagesChild =
          insideSitePackages || path.resolve(currentDir) === path.resolve(sitePackagesDir);

        if (entry.name === "__pycache__") {
          removeDirectory(fullPath);
          continue;
        }
        if (
          isSitePackagesChild &&
          (entry.name === "tests" || entry.name === "test")
        ) {
          removeDirectory(fullPath);
          continue;
        }
        walkAndClean(fullPath, isSitePackagesChild);
      } else {
        if (
          entry.name.endsWith(".lib") ||
          entry.name.endsWith(".pyc") ||
          entry.name.endsWith(".pyo")
        ) {
          removeFile(fullPath);
        }
      }
    }
  };

  walkAndClean(pythonDistDir, false);
  return stats;
}

async function main() {
  console.log("=== Embedded Python ビルド開始 ===\n");

  // 1. 出力ディレクトリをクリーンアップ
  if (fs.existsSync(PYTHON_DIST_DIR)) {
    console.log("[Clean] python-dist フォルダを削除中...");
    fs.rmSync(PYTHON_DIST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(PYTHON_DIST_DIR, { recursive: true });

  // 2. Embedded Python をダウンロード (キャッシュがなければ)
  const embedZipPath = path.join(
    EMBED_CACHE_DIR,
    `python-${PYTHON_VERSION}-embed.zip`,
  );
  if (!fs.existsSync(embedZipPath)) {
    console.log("\n[Step 1] Embedded Python をダウンロード中...");
    fs.mkdirSync(EMBED_CACHE_DIR, { recursive: true });
    await downloadFile(PYTHON_EMBEDDED_URL, embedZipPath);
  } else {
    console.log("\n[Step 1] Embedded Python はキャッシュ済み");
  }

  // 3. 解凍
  console.log("\n[Step 2] Embedded Python を解凍中...");
  extractZip(embedZipPath, PYTHON_DIST_DIR);

  // 4. python311._pth を編集して pip を有効化
  console.log("\n[Step 3] pip を有効化中...");
  const pthFile = path.join(PYTHON_DIST_DIR, "python311._pth");
  if (fs.existsSync(pthFile)) {
    let content = fs.readFileSync(pthFile, "utf8");
    // 'import site' のコメントを解除
    content = content.replace("#import site", "import site");
    // Lib/site-packages を追加
    if (!content.includes("Lib/site-packages")) {
      content += "\nLib/site-packages\n";
    }
    fs.writeFileSync(pthFile, content);
  }

  // 5. get-pip.py をダウンロードして実行
  const getPipPath = path.join(PYTHON_DIST_DIR, "get-pip.py");
  console.log("\n[Step 4] pip をインストール中...");
  await downloadFile(GET_PIP_URL, getPipPath);

  const pythonExe = path.join(PYTHON_DIST_DIR, "python.exe");
  const getPipRes = spawnSync(
    pythonExe,
    [getPipPath, "--no-warn-script-location"],
    {
      stdio: "inherit",
      cwd: PYTHON_DIST_DIR,
    },
  );
  if (getPipRes.error) {
    throw getPipRes.error;
  }
  if (getPipRes.status !== 0) {
    throw new Error(`get-pip.py の実行に失敗しました (exit code: ${getPipRes.status})`);
  }

  // get-pip.py を削除
  fs.unlinkSync(getPipPath);

  // 6. 依存パッケージをインストール
  console.log("\n[Step 5] 依存パッケージをインストール中...");
  const requirementsPath = path.join(PYTHON_DIR, "requirements.txt");
  const pipExe = path.join(PYTHON_DIST_DIR, "Scripts", "pip.exe");

  const pipInstallRes = spawnSync(
    pipExe,
    [
      "install",
      "-r",
      requirementsPath,
      "--no-warn-script-location",
      "--target",
      path.join(PYTHON_DIST_DIR, "Lib", "site-packages"),
    ],
    {
      stdio: "inherit",
      cwd: PYTHON_DIST_DIR,
    },
  );
  if (pipInstallRes.error) {
    throw pipInstallRes.error;
  }
  if (pipInstallRes.status !== 0) {
    throw new Error(`pip install に失敗しました (exit code: ${pipInstallRes.status})`);
  }

  // 7. Python スクリプトをコピー
  console.log("\n[Step 6] Python スクリプトをコピー中...");
  const scripts = [
    "lrc_generator.py",
    "vocal_separator.py",
    "music_visualizer.py",
  ];
  for (const script of scripts) {
    const src = path.join(PYTHON_DIR, script);
    const dest = path.join(PYTHON_DIST_DIR, script);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dest);
      console.log(`  - ${script}`);
    }
  }

  // 8. 不要なファイルを削除してサイズ削減
  console.log("\n[Step 7] 不要なファイルを削除中...");
  const cleanStats = cleanupPythonDist(PYTHON_DIST_DIR);
  console.log(
    `  - 削除: ${cleanStats.removedFiles} files / ${cleanStats.removedDirs} dirs (${(cleanStats.freedBytes / 1024 / 1024).toFixed(1)} MB 削減)`,
  );

  console.log("\n=== ビルド完了 ===");
  console.log(`出力: ${PYTHON_DIST_DIR}`);

  const totalSize = getDirSize(PYTHON_DIST_DIR);
  console.log(`サイズ: ${(totalSize / 1024 / 1024).toFixed(1)} MB`);
}

function runCleanupOnly() {
  if (!fs.existsSync(PYTHON_DIST_DIR)) {
    throw new Error(`python-dist が見つかりません: ${PYTHON_DIST_DIR}`);
  }
  const beforeSize = getDirSize(PYTHON_DIST_DIR);
  console.log(`クリーンアップ前: ${(beforeSize / 1024 / 1024).toFixed(2)} MB`);
  const stats = cleanupPythonDist(PYTHON_DIST_DIR);
  const afterSize = getDirSize(PYTHON_DIST_DIR);
  console.log(
    `削除: ${stats.removedFiles} files / ${stats.removedDirs} dirs (${(stats.freedBytes / 1024 / 1024).toFixed(2)} MB)`,
  );
  console.log(`クリーンアップ後: ${(afterSize / 1024 / 1024).toFixed(2)} MB`);
}

if (require.main === module) {
  const runner = process.argv.includes("--cleanup-only") ? runCleanupOnly : main;
  Promise.resolve()
    .then(() => runner())
    .catch((err) => {
      console.error("ビルドエラー:", err);
      process.exit(1);
    });
}

module.exports = { cleanupPythonDist, main, resolveTarExecutable };
