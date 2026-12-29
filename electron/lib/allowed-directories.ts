import * as path from "path";

/** ユーザーがディレクトリ選択ダイアログで承認したディレクトリ */
const allowedDirectories = new Set<string>();

/** ユーザーがファイル選択ダイアログで承認した単一ファイル */
const allowedFiles = new Set<string>();

function normalizeDirectoryPath(directoryPath: string): string {
  const resolved = path.resolve(directoryPath);
  // Windows のパスは大文字小文字を区別しない
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** ダイアログで選択されたディレクトリを許可リストに追加する */
export function allowDirectory(directoryPath: string): void {
  allowedDirectories.add(normalizeDirectoryPath(directoryPath));
}

/** 許可済みディレクトリかどうか */
export function isDirectoryAllowed(directoryPath: string): boolean {
  return allowedDirectories.has(normalizeDirectoryPath(directoryPath));
}

/** ダイアログで選択された単一ファイルを許可リストに追加する */
export function allowFile(filePath: string): void {
  allowedFiles.add(normalizeDirectoryPath(filePath));
}

/** 許可済み単一ファイルかどうか */
export function isFileAllowed(filePath: string): boolean {
  return allowedFiles.has(normalizeDirectoryPath(filePath));
}

/** 許可済み単一ファイルをクリアする（アプリ終了時・テスト用） */
export function clearAllowedFiles(): void {
  allowedFiles.clear();
}

/** 2つのパスが同一ディレクトリを指すか */
export function isSameDirectoryPath(a: string, b: string): boolean {
  return normalizeDirectoryPath(a) === normalizeDirectoryPath(b);
}

/**
 * 指定されたファイルパスが指定ディレクトリ配下にあるか判定する
 */
export function isPathInsideDirectory(
  filePath: string,
  directoryPath: string,
): boolean {
  const normalizedDir = normalizeDirectoryPath(directoryPath);
  const normalizedFile = normalizeDirectoryPath(filePath);
  const rel = path.relative(normalizedDir, normalizedFile);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * 指定されたファイルパスが許可済みディレクトリのいずれかの配下にあるか判定する
 */
export function isPathInsideAllowedDirectories(filePath: string): boolean {
  for (const allowedDir of allowedDirectories) {
    const normalizedFile = normalizeDirectoryPath(filePath);
    const rel = path.relative(allowedDir, normalizedFile);
    if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return true;
    }
  }
  return false;
}
