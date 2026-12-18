// デスクトップ専用（Electronメインプロセス / オフラインDB / IPC）の型定義
// web版 badwave の types/index.ts との差分をここに集約し、
// 共有型（types/index.ts）のドリフトを防ぐ

export interface LocalFile {
  path: string;
  metadata?: FileMetadata;
  error?: string;
  lastModified?: number;
}

/**
 * Electron IPC用のメタデータ型
 */
export interface FileMetadata {
  title?: string;
  artist?: string;
  album?: string;
  genre?: string;
  year?: number;
  track?: number;
  duration?: number;
  picture?: { format: string; data: Buffer }[];
  common?: {
    title?: string;
    artist?: string;
    album?: string;
    genre?: string[];
    year?: number;
    track?: number;
  };
  format?: {
    duration?: number;
    bitrate?: number;
    sampleRate?: number;
  };
}

/**
 * ライブラリファイル情報の型
 */
export interface LibraryFileInfo {
  metadata?: FileMetadata;
  lastModified: number;
  error?: string;
}

/**
 * ライブラリ全体の型
 */
export interface MusicLibrary {
  directoryPath: string;
  files: {
    [filePath: string]: LibraryFileInfo;
  };
}

// renderer/main間で共有する型定義

export interface OfflineSong {
  id: string;
  user_id: string;
  title: string;
  author: string;
  // レンダラーの Song 型と構造的に互換にする
  // (DB 上は null になり得るが UI 層では string として扱う)
  song_path: string;
  // DB 列は nullable。UI 層の Song 型 (image_path: string) に渡す前に利用側で正規化する
  image_path: string | null;
  original_song_path: string | null;
  original_image_path: string | null;
  duration?: number;
  genre?: string;
  lyrics?: string;
  created_at: string;
  downloaded_at: Date | null;
}

export interface SongDownloadPayload {
  id: string;
  userId: string;
  title: string;
  author: string;
  song_path: string;
  image_path: string;
  duration?: number;
  genre?: string;
  lyrics?: string;
  video_path?: string;
  created_at: string;
}

// ============================================================================
// Visualizer (ビジュアライザー動画)
// ============================================================================

/** クロップの UI 状態（画像内の正規化座標） */
export interface VisualizerCrop {
  /** クロップ中心の X (0..1) */
  centerX: number;
  /** クロップ中心の Y (0..1) */
  centerY: number;
  /** ズーム (0.05..1.0)。1.0 = 最大正方形 */
  scale: number;
}

/** Python に渡す実際のクロップ値 */
export interface VisualizerCropValues {
  cropX: number;
  cropY: number;
  cropScale: number;
}

export interface VisualizerOptions {
  /** 出力サイズ（UI では 552 固定） */
  size: number;
  /** 出力フレームレート（24fps 固定） */
  fps: 24;
  /** null = 全編 */
  durationSec: number | null;
  crf: number;
  seed?: number;
  themeColor?: string;
  intensity?: number;
  /** false のとき CPU 固定。未指定は auto */
  useGpu?: boolean;
}

export interface VisualizerPrepareRequest {
  songId: string;
}

export type VisualizerOpenOutputMode = "folder" | "play";

export interface VisualizerPrepareResult {
  success: boolean;
  error?: string;
  code?: string;
  /** プレビュー画像の URL（badwave:// または https） */
  previewUrl?: string;
  /** 音源を解決できたか */
  audioAvailable?: boolean;
  /** 画像が無く、ユーザー選択が必要か */
  needsImage?: boolean;
  /** 保存済みクロップ */
  savedCrop?: VisualizerCrop;
  /** 保存済み生成オプション */
  savedOptions?: Partial<VisualizerOptions>;
  /** 初期クロップ */
  defaultCrop?: VisualizerCrop;
  title?: string;
  author?: string;
  /** 生成エンジンが利用可能か */
  available?: boolean;
}

export interface VisualizerStartRequest {
  /** レンダラーが生成するジョブID（キャンセル用） */
  jobId: string;
  songId: string;
  /** ユーザーが選択した画像（メインプロセスのダイアログ経由） */
  imageOverridePath?: string;
  crop: VisualizerCrop;
  cropValues: VisualizerCropValues;
  options: VisualizerOptions;
}

export interface VisualizerStartResult {
  success: boolean;
  outputPath?: string;
  error?: string;
  code?: string;
  seed?: number;
  elapsedSec?: number;
}

export interface VisualizerProgressEvent {
  songId: string;
  jobId: string;
  phase: "prepare" | "analyze" | "render" | "encode" | "done" | "error";
  current?: number;
  total?: number;
  percent?: number;
  message?: string;
  code?: string;
}

export interface VisualizerSavedSettings {
  songs?: Record<
    string,
    VisualizerCrop & {
      options?: Partial<VisualizerOptions>;
    }
  >;
  outputDir?: string;
  useGpu?: boolean;
}

/**
 * ミニプレイヤーに渡すカラースキーム（アプリの --theme-* 変数と同じ RGB 文字列）
 */
export interface MiniPlayerTheme {
  theme300: string;
  theme400: string;
  theme500: string;
  theme600: string;
  theme900: string;
}

/**
 * ミニプレイヤーに送受信する再生状態（main / preload / renderer で共有）
 *
 * `theme` はミニプレイヤーが別オリジン（file://）で動作し localStorage の
 * カラースキームを読めないため、状態と一緒に渡して外観を同期させる。
 */
export interface MiniPlayerState {
  song: {
    id: string;
    title: string;
    author: string;
    image_path: string | null;
  } | null;
  isPlaying: boolean;
  theme?: MiniPlayerTheme;
}

/**
 * electron-store に保存する認証ユーザー情報（main / preload / renderer で共有）
 */
export interface CachedUser {
  id: string;
  email?: string;
  avatarUrl?: string;
}

/**
 * Discord RPC に渡すアクティビティ（preload / renderer で共有）
 */
export interface DiscordActivity {
  details?: string;
  state?: string;
  startTimestamp?: number;
  endTimestamp?: number;
  largeImageKey?: string;
  largeImageText?: string;
  smallImageKey?: string;
  smallImageText?: string;
  instance?: boolean;
}

/**
 * セクションデータのアイテム型（get-section-data用）
 */
export interface SectionItem {
  id: string;
  userId?: string | null;
  title: string;
  author?: string;
  description?: string | null;
  genre?: string | null;
  video_path?: string | null;
  thumbnail_path?: string | null;
  local_video_path?: string | null;
  local_thumbnail_path?: string | null;
  image_path?: string | null;
  is_public?: boolean;
  created_at?: string | null;
  [key: string]: unknown;
}

/**
 * DBのsongsテーブル行の型（mapDbSongToResponse用）
 */
export interface DbSongRow {
  id: string;
  userId?: string | null;
  title: string;
  author: string;
  originalSongPath?: string | null;
  originalImagePath?: string | null;
  originalVideoPath?: string | null;
  songPath?: string | null;
  imagePath?: string | null;
  videoPath?: string | null;
  duration?: number | null;
  genre?: string | null;
  playCount?: number | null;
  likeCount?: number | null;
  lyrics?: string | null;
  createdAt?: string | null;
  [key: string]: unknown;
}

/**
 * DBのplaylistsテーブル行の型（mapDbPlaylistToResponse用）
 */
export interface DbPlaylistRow {
  id: string;
  userId: string;
  title: string;
  imagePath?: string | null;
  isPublic?: boolean | null;
  createdAt?: string | null;
}
