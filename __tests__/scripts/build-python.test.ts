import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const {
  cleanupPythonDist,
  resolveTarExecutable,
} = require("@/scripts/build-python.js");

function createFile(baseDir: string, relPath: string, size = 128) {
  const fullPath = path.join(baseDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, Buffer.alloc(size, 65));
  return fullPath;
}

describe("build-python cleanupPythonDist", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "badwave-python-dist-"));
  });

  afterEach(() => {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("不要なビルド成果物(.lib, __pycache__, .pyc/.pyo, tests/test, torch/include, pip, Scripts)を削除しつつ、必須ランタイムと*.dist-info・testing・*.dll/*.pydを保持する", () => {
    // 削除対象ファイル・ディレクトリ
    const libFile = createFile(tmpDir, "Lib/site-packages/torch/lib/dnnl.lib", 1024);
    const pycachePyc = createFile(
      tmpDir,
      "Lib/site-packages/foo/__pycache__/bar.cpython-311.pyc",
      256,
    );
    const loosePyc = createFile(tmpDir, "Lib/site-packages/foo/baz.pyc", 128);
    const loosePyo = createFile(tmpDir, "Lib/site-packages/foo/qux.pyo", 128);
    const testsFile = createFile(
      tmpDir,
      "Lib/site-packages/scipy/stats/tests/test_a.py",
      512,
    );
    const testDirFile = createFile(
      tmpDir,
      "Lib/site-packages/onnx/backend/test/case.py",
      512,
    );
    const torchIncludeFile = createFile(
      tmpDir,
      "Lib/site-packages/torch/include/ATen/header.h",
      256,
    );
    const pipPkgFile = createFile(tmpDir, "Lib/site-packages/pip/main.py", 256);
    const scriptsPip = createFile(tmpDir, "Scripts/pip.exe", 512);
    const scriptsWheel = createFile(tmpDir, "Scripts/wheel.exe", 512);

    // 絶対保持対象ファイル・ディレクトリ
    const distInfoMetadata = createFile(
      tmpDir,
      "Lib/site-packages/audio_separator-0.41.0.dist-info/METADATA",
      200,
    );
    const torchTesting = createFile(
      tmpDir,
      "Lib/site-packages/torch/testing/_internal.py",
      200,
    );
    const numpyTesting = createFile(
      tmpDir,
      "Lib/site-packages/numpy/testing/utils.py",
      200,
    );
    const torchDll = createFile(
      tmpDir,
      "Lib/site-packages/torch/lib/torch_cpu.dll",
      2048,
    );
    const pydFile = createFile(
      tmpDir,
      "Lib/site-packages/numpy/_core/_multiarray_umath.pyd",
      1024,
    );
    const pythonExe = createFile(tmpDir, "python.exe", 1024);
    const pythonDll = createFile(tmpDir, "python311.dll", 1024);
    const pythonPth = createFile(tmpDir, "python311._pth", 128);
    const pythonZip = createFile(tmpDir, "python311.zip", 1024);
    const lrcScript = createFile(tmpDir, "lrc_generator.py", 512);
    const vocalScript = createFile(tmpDir, "vocal_separator.py", 512);

    const stats = cleanupPythonDist(tmpDir);

    // 削除されたことの確認
    expect(fs.existsSync(libFile)).toBe(false);
    expect(fs.existsSync(pycachePyc)).toBe(false);
    expect(fs.existsSync(path.dirname(pycachePyc))).toBe(false);
    expect(fs.existsSync(loosePyc)).toBe(false);
    expect(fs.existsSync(loosePyo)).toBe(false);
    expect(fs.existsSync(testsFile)).toBe(false);
    expect(fs.existsSync(path.dirname(testsFile))).toBe(false);
    expect(fs.existsSync(testDirFile)).toBe(false);
    expect(fs.existsSync(path.dirname(testDirFile))).toBe(false);
    expect(fs.existsSync(torchIncludeFile)).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "Lib/site-packages/torch/include"))).toBe(false);
    expect(fs.existsSync(pipPkgFile)).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "Lib/site-packages/pip"))).toBe(false);
    expect(fs.existsSync(scriptsPip)).toBe(false);
    expect(fs.existsSync(scriptsWheel)).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "Scripts"))).toBe(false);

    // 保持されたことの確認
    expect(fs.existsSync(distInfoMetadata)).toBe(true);
    expect(fs.existsSync(torchTesting)).toBe(true);
    expect(fs.existsSync(numpyTesting)).toBe(true);
    expect(fs.existsSync(torchDll)).toBe(true);
    expect(fs.existsSync(pydFile)).toBe(true);
    expect(fs.existsSync(pythonExe)).toBe(true);
    expect(fs.existsSync(pythonDll)).toBe(true);
    expect(fs.existsSync(pythonPth)).toBe(true);
    expect(fs.existsSync(pythonZip)).toBe(true);
    expect(fs.existsSync(lrcScript)).toBe(true);
    expect(fs.existsSync(vocalScript)).toBe(true);

    // 統計情報の確認
    expect(stats.removedFiles).toBeGreaterThanOrEqual(10);
    expect(stats.removedDirs).toBeGreaterThanOrEqual(6);
    expect(stats.freedBytes).toBe(1024 + 256 + 128 + 128 + 512 + 512 + 256 + 256 + 512 + 512);
  });

  it("存在しないディレクトリを指定しても安全にゼロ統計を返す", () => {
    const missingDir = path.join(tmpDir, "does-not-exist");
    const stats = cleanupPythonDist(missingDir);
    expect(stats).toEqual({ removedFiles: 0, removedDirs: 0, freedBytes: 0 });
  });
});

describe("build-python resolveTarExecutable", () => {
  it("Windows で SystemRoot\\System32\\tar.exe が存在する場合はそのフルパスを返す", () => {
    const systemRoot = "C:\\Windows";
    const expected = path.join(systemRoot, "System32", "tar.exe");
    const existsMock = (p: string) => p === expected;

    expect(resolveTarExecutable("win32", systemRoot, existsMock)).toBe(
      expected,
    );
  });

  it("Windows でも tar.exe が見つからない場合、または非 Windows 環境では 'tar' を返す", () => {
    expect(resolveTarExecutable("win32", "C:\\Windows", () => false)).toBe(
      "tar",
    );
    expect(resolveTarExecutable("win32", "", () => true)).toBe("tar");
    expect(resolveTarExecutable("linux", "/usr", () => true)).toBe("tar");
  });
});
