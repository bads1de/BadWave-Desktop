"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Music,
  Play,
  SlidersHorizontal,
  Sparkles,
  Video,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import Button from "@/components/common/Button";
import CropEditor from "@/components/visualizer/CropEditor";
import useVisualizer from "@/hooks/visualizer/useVisualizer";
import { visualizer as visualizerApi } from "@/libs/electron";
import { isNearlySquare } from "@/libs/visualizer/crop";
import type { Song } from "@/types";

type DownloadTab = "audio" | "video" | "visualizer";

interface PreviewDownloadModalProps {
  isOpen: boolean;
  onClose: () => void;
  song: Song;
  audioUrl?: string;
  videoUrl?: string;
  handleDownloadClick: (type: "audio" | "video") => void;
  initialTab?: DownloadTab;
}

const PHASE_LABELS: Record<string, string> = {
  prepare: "準備中",
  analyze: "音声を解析中",
  render: "フレームを描画中",
  encode: "エンコード中",
  done: "完了",
  error: "エラー",
};

function formatEstimate(seconds: number | null, useGpu: boolean): string {
  if (!seconds || seconds <= 0) return "曲の長さに依存";
  const ratio = useGpu ? 0.51 : 1.6;
  const estimated = seconds * ratio + 3.5;
  if (estimated < 60) return `約${Math.ceil(estimated)}秒`;
  return `約${(estimated / 60).toFixed(1)}分`;
}

function formatSize(seconds: number | null): string {
  if (!seconds || seconds <= 0) return "-";
  const mb = seconds * 0.085;
  return mb < 1 ? `${Math.round(mb * 1024)}KB` : `約${mb.toFixed(1)}MB`;
}

const PreviewDownloadModal: React.FC<PreviewDownloadModalProps> = ({
  isOpen,
  onClose,
  song,
  audioUrl,
  videoUrl,
  handleDownloadClick,
  initialTab = "audio",
}) => {
  const [tab, setTab] = useState<DownloadTab>(initialTab);
  const [hasOpenedVisualizer, setHasOpenedVisualizer] = useState(
    initialTab === "visualizer",
  );
  const [showSquareCropEditor, setShowSquareCropEditor] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const isVisualizerActive =
    isOpen && (tab === "visualizer" || hasOpenedVisualizer);
  const viz = useVisualizer({ songId: song.id, isOpen: isVisualizerActive });
  const { setImageSize } = viz;

  const handleImageSize = useCallback(
    (width: number, height: number) => {
      setImageSize({ width, height });
    },
    [setImageSize],
  );

  useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
      setShowSquareCropEditor(false);
      setHasOpenedVisualizer(initialTab === "visualizer");
    } else {
      setHasOpenedVisualizer(false);
    }
  }, [initialTab, isOpen, song.id]);

  useEffect(() => {
    setShowSquareCropEditor(false);
  }, [viz.previewUrl]);

  useEffect(() => {
    if (!viz.isGenerating) {
      setElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    setElapsedSec(0);
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [viz.isGenerating]);

  const title = viz.title || song.title || "Untitled";
  const artist = viz.author || song.author || "Unknown Artist";
  const durationForEstimate =
    viz.options.durationSec ??
    (typeof song.duration === "number" && song.duration > 0
      ? song.duration
      : null);

  const progressPercent = viz.progress?.percent ?? 0;
  const showProgress =
    viz.isGenerating ||
    (viz.progress !== null &&
      viz.progress.phase !== "done" &&
      viz.progress.phase !== "error");
  const canGenerate =
    viz.available &&
    Boolean(viz.previewUrl) &&
    Boolean(viz.imageSize) &&
    !viz.isGenerating &&
    !viz.isLoading;

  const handleOpenChange = (open: boolean) => {
    if (open) return;
    if (viz.isGenerating) {
      const shouldCancel = window.confirm(
        "生成中です。キャンセルして閉じますか？",
      );
      if (!shouldCancel) return;
      void viz.cancel();
    }
    onClose();
  };

  const handleClose = () => {
    handleOpenChange(false);
  };

  const handleGenerate = async () => {
    await viz.start();
  };

  const isDefaultCrop =
    Math.abs(viz.crop.centerX - 0.5) < 0.001 &&
    Math.abs(viz.crop.centerY - 0.5) < 0.001 &&
    Math.abs(viz.crop.scale - 1) < 0.001;
  const isSquareCollapsed = Boolean(
    viz.previewUrl &&
      viz.imageSize &&
      isNearlySquare(viz.imageSize.width, viz.imageSize.height) &&
      isDefaultCrop &&
      !showSquareCropEditor,
  );

  const successResult = viz.result?.success ? viz.result : null;
  const errorResult =
    viz.result && !viz.result.success ? viz.result : null;
  const displayError = viz.error || errorResult?.error || null;

  const tabs = useMemo(
    () => [
      { value: "audio" as const, label: "音声", icon: Music },
      { value: "video" as const, label: "オリジナル動画", icon: Video },
      { value: "visualizer" as const, label: "ビジュアライザー", icon: Sparkles },
    ],
    [],
  );

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[760px] max-h-[90vh] overflow-y-auto custom-scrollbar bg-[#0a0a0f] border-theme-500/30 text-white font-mono">
        <DialogHeader>
          <DialogTitle className="text-lg font-medium text-white/90">
            <span className="text-theme-500/60 text-[10px] uppercase tracking-[0.3em]">
              {"// ASSET_EXTRACTION"}
            </span>
            <span className="block mt-1 text-white/90 text-base normal-case tracking-normal">
              {title}
            </span>
            <span className="block text-[10px] uppercase tracking-widest text-theme-500/50 mt-0.5">
              {artist}
            </span>
          </DialogTitle>
          <DialogDescription className="sr-only">
            楽曲の音声・オリジナル動画のダウンロードおよびビジュアライザー動画の生成設定
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(value) => {
            const nextTab = value as DownloadTab;
            setTab(nextTab);
            if (nextTab === "visualizer") {
              setHasOpenedVisualizer(true);
            }
          }}
        >
          <TabsList className="w-full justify-start gap-1 bg-[#0a0a0f] border border-theme-500/20 rounded-none h-auto p-1">
            {tabs.map(({ value, label, icon: Icon }) => (
              <TabsTrigger
                key={value}
                value={value}
                className="flex-1 gap-2 rounded-none text-[10px] uppercase tracking-widest text-theme-500/60 data-[state=active]:bg-theme-500/15 data-[state=active]:text-theme-300"
              >
                <Icon size={12} />
                {label}
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="audio" className="mt-5">
            {audioUrl ? (
              <div className="space-y-4">
                <div className="w-full bg-white/5 p-6 ring-1 ring-theme-500/20">
                  <audio
                    className="w-full"
                    controls
                    src={audioUrl}
                    preload="metadata"
                  />
                </div>
                <Button
                  type="button"
                  className="w-full"
                  onClick={() => handleDownloadClick("audio")}
                >
                  <Download size={14} className="mr-2" />
                  音声をダウンロード
                </Button>
              </div>
            ) : (
              <p className="text-xs text-theme-500/50 uppercase tracking-widest">
                音声プレビューは利用できません。
              </p>
            )}
          </TabsContent>

          <TabsContent value="video" className="mt-5">
            {videoUrl ? (
              <div className="space-y-4">
                <div className="relative aspect-video w-full overflow-hidden ring-1 ring-theme-500/20">
                  <video
                    className="h-full w-full"
                    controls
                    src={videoUrl}
                    preload="metadata"
                  />
                </div>
                <Button
                  type="button"
                  className="w-full"
                  onClick={() => handleDownloadClick("video")}
                >
                  <Download size={14} className="mr-2" />
                  オリジナル動画をダウンロード
                </Button>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 border border-theme-500/20 px-6 py-10 text-center">
                <Video size={22} className="text-theme-500/40" />
                <p className="text-[10px] uppercase tracking-widest text-theme-500/50">
                  オリジナル動画はありません。
                  <br />
                  ビジュアライザーから動画を生成できます。
                </p>
              </div>
            )}
          </TabsContent>

          <TabsContent value="visualizer" className="mt-5">
            {viz.isLoading ? (
              <div className="flex items-center justify-center gap-2 py-16 text-[10px] uppercase tracking-widest text-theme-500/60">
                <Loader2 size={16} className="animate-spin" />
                準備中...
              </div>
            ) : (
              <div className="grid gap-5 sm:grid-cols-[320px_1fr]">
                <div>
                  {viz.previewUrl ? (
                    isSquareCollapsed ? (
                      <div className="space-y-3 font-mono">
                        <div className="flex items-center justify-between text-[9px] uppercase tracking-widest text-theme-500/60">
                          <span>{"// CROP_PREVIEW 552x552"}</span>
                          <span>正方形（全体表示）</span>
                        </div>
                        <div className="relative mx-auto h-[320px] w-[320px] overflow-hidden border border-theme-500/30 bg-[#0a0a0f]">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={viz.previewUrl}
                            alt="カバー画像プレビュー"
                            className="h-full w-full object-contain"
                            onLoad={(event) => {
                              const img = event.currentTarget;
                              if (img.naturalWidth && img.naturalHeight) {
                                viz.setImageSize({
                                  width: img.naturalWidth,
                                  height: img.naturalHeight,
                                });
                              }
                            }}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowSquareCropEditor(true)}
                          disabled={viz.isGenerating}
                          className="w-full border border-theme-500/30 px-3 py-1.5 text-[9px] uppercase tracking-widest text-theme-500/70 transition-colors hover:border-theme-500/70 hover:text-white disabled:opacity-40"
                        >
                          クロップを調整
                        </button>
                      </div>
                    ) : (
                      <CropEditor
                        imageUrl={viz.previewUrl}
                        crop={viz.crop}
                        onChange={viz.setCrop}
                        onImageSize={handleImageSize}
                        disabled={viz.isGenerating}
                      />
                    )
                  ) : (
                    <div className="flex aspect-square w-full max-w-[320px] flex-col items-center justify-center gap-3 border border-dashed border-theme-500/30 bg-[#0a0a0f] text-center">
                      <ImageIcon size={28} className="text-theme-500/40" />
                      <p className="px-4 text-[9px] uppercase tracking-widest text-theme-500/50">
                        背景画像がありません
                      </p>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => void viz.selectImage()}
                    disabled={viz.isGenerating}
                    className="mt-3 w-full border border-theme-500/30 px-3 py-2 text-[9px] uppercase tracking-widest text-theme-500/70 transition-colors hover:border-theme-500/70 hover:text-white disabled:opacity-40"
                  >
                    <ImageIcon size={11} className="mr-2 inline" />
                    画像を選択
                  </button>
                </div>

                <div className="space-y-4">
                  <div className="border border-theme-500/20 p-3">
                    <div className="flex items-center justify-between text-[9px] uppercase tracking-widest text-theme-500/60">
                      <span>{"// OUTPUT"}</span>
                      <span className="tabular-nums text-theme-300">
                        552×552 / 24fps
                      </span>
                    </div>
                    <div className="mt-2 text-[10px] text-theme-500/40 uppercase tracking-widest">
                      固定解像度・24fps / H.264 + AAC
                    </div>
                  </div>

                  <div className="space-y-2">
                    <span className="text-[9px] uppercase tracking-widest text-theme-500/60">
                      長さ
                    </span>
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        { label: "30秒", value: 30 },
                        { label: "60秒", value: 60 },
                        { label: "全編", value: null },
                      ].map(({ label, value }) => (
                        <button
                          key={label}
                          type="button"
                          disabled={viz.isGenerating}
                          onClick={() => viz.setOptions({ durationSec: value })}
                          className={`border px-2 py-2 text-[9px] uppercase tracking-widest transition-colors disabled:opacity-40 ${
                            viz.options.durationSec === value
                              ? "border-theme-500/70 bg-theme-500/15 text-theme-300"
                              : "border-theme-500/20 text-theme-500/60 hover:border-theme-500/50 hover:text-white"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    {viz.options.durationSec === null && (
                      <p className="flex items-center gap-1.5 text-[9px] text-amber-300/80">
                        <AlertTriangle size={12} className="shrink-0" />
                        全編の生成には数分かかる場合があります。
                      </p>
                    )}
                  </div>

                  <div className="border border-theme-500/20">
                    <button
                      type="button"
                      onClick={() => setShowAdvanced((prev) => !prev)}
                      className="flex w-full items-center justify-between px-3 py-2 text-[9px] uppercase tracking-widest text-theme-500/70 hover:text-white"
                    >
                      <span className="flex items-center gap-2">
                        <SlidersHorizontal size={12} />
                        詳細設定
                      </span>
                      {showAdvanced ? (
                        <ChevronUp size={12} />
                      ) : (
                        <ChevronDown size={12} />
                      )}
                    </button>
                    {showAdvanced && (
                      <div className="space-y-3 border-t border-theme-500/15 p-3 text-[9px] uppercase tracking-widest text-theme-500/70">
                        <div className="space-y-1">
                          <span>画質</span>
                          <div className="grid grid-cols-3 gap-1.5">
                            {[
                              { label: "高 (CRF 18)", crf: 18 },
                              { label: "標準 (CRF 20)", crf: 20 },
                              { label: "軽量 (CRF 23)", crf: 23 },
                            ].map(({ label, crf }) => (
                              <button
                                key={crf}
                                type="button"
                                disabled={viz.isGenerating}
                                onClick={() => viz.setOptions({ crf })}
                                className={`border px-1.5 py-1.5 transition-colors disabled:opacity-40 ${
                                  viz.options.crf === crf
                                    ? "border-theme-500/70 bg-theme-500/15 text-theme-300"
                                    : "border-theme-500/20 text-theme-500/60 hover:border-theme-500/50 hover:text-white"
                                }`}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <label className="block space-y-1">
                          <div className="flex items-center justify-between">
                            <span>エフェクト強度</span>
                            <span className="tabular-nums text-theme-300">
                              {(viz.options.intensity ?? 1).toFixed(1)}
                            </span>
                          </div>
                          <input
                            type="range"
                            aria-label="エフェクト強度"
                            min={0.5}
                            max={1.5}
                            step={0.1}
                            disabled={viz.isGenerating}
                            value={viz.options.intensity ?? 1}
                            onChange={(event) =>
                              viz.setOptions({
                                intensity: Number(event.target.value),
                              })
                            }
                            className="w-full accent-[rgb(var(--theme-500))]"
                          />
                        </label>

                        <label className="block space-y-1">
                          <span>シード</span>
                          <input
                            type="number"
                            aria-label="シード"
                            min={0}
                            max={2147483647}
                            placeholder="ランダム"
                            disabled={viz.isGenerating}
                            value={viz.options.seed ?? ""}
                            onChange={(event) => {
                              const raw = event.target.value.trim();
                              if (!raw) {
                                viz.setOptions({ seed: undefined });
                                return;
                              }
                              const parsed = Number.parseInt(raw, 10);
                              if (!Number.isNaN(parsed) && parsed >= 0) {
                                viz.setOptions({
                                  seed: Math.min(parsed, 2_147_483_647),
                                });
                              }
                            }}
                            className="w-full border border-theme-500/20 bg-[#0a0a0f] px-2 py-1 text-[10px] text-white placeholder:text-theme-500/30 focus:border-theme-500/60 focus:outline-none"
                          />
                        </label>

                        <div className="space-y-1.5">
                          <label className="flex items-center justify-between gap-2">
                            <span>テーマ色を手動指定</span>
                            <input
                              type="checkbox"
                              aria-label="テーマ色を手動指定"
                              checked={Boolean(viz.options.themeColor)}
                              disabled={viz.isGenerating}
                              onChange={(event) =>
                                viz.setOptions({
                                  themeColor: event.target.checked
                                    ? "#F7F5F1"
                                    : undefined,
                                })
                              }
                              className="h-4 w-4 accent-[rgb(var(--theme-500))]"
                            />
                          </label>
                          {viz.options.themeColor && (
                            <div className="flex items-center gap-2">
                              <input
                                type="color"
                                aria-label="テーマ色"
                                disabled={viz.isGenerating}
                                value={viz.options.themeColor}
                                onChange={(event) =>
                                  viz.setOptions({
                                    themeColor: event.target.value.toUpperCase(),
                                  })
                                }
                                className="h-7 w-10 cursor-pointer border border-theme-500/30 bg-transparent p-0"
                              />
                              <span className="tabular-nums text-theme-300">
                                {viz.options.themeColor}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  <label className="flex items-center justify-between gap-3 border border-theme-500/20 px-3 py-2 text-[9px] uppercase tracking-widest text-theme-500/60">
                    <span className="flex items-center gap-2">
                      <Cpu size={12} />
                      GPU加速（DirectML）
                    </span>
                    <input
                      type="checkbox"
                      checked={viz.options.useGpu !== false}
                      disabled={viz.isGenerating}
                      onChange={(event) =>
                        viz.setOptions({ useGpu: event.target.checked })
                      }
                      className="h-4 w-4 accent-[rgb(var(--theme-500))]"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-2 text-[9px] uppercase tracking-widest text-theme-500/50">
                    <div className="border border-theme-500/10 px-2 py-1.5">
                      推定時間
                      <span className="block text-theme-300 tabular-nums">
                        {formatEstimate(
                          durationForEstimate,
                          viz.options.useGpu !== false,
                        )}
                      </span>
                    </div>
                    <div className="border border-theme-500/10 px-2 py-1.5">
                      推定サイズ
                      <span className="block text-theme-300 tabular-nums">
                        {formatSize(durationForEstimate)}
                      </span>
                    </div>
                  </div>

                  {displayError && (
                    <div className="flex items-start gap-2 border border-red-500/30 bg-red-500/5 p-3 text-[10px] text-red-300/90">
                      <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                      <span className="break-words">{displayError}</span>
                    </div>
                  )}

                  {showProgress ? (
                    <div
                      role="status"
                      aria-live="polite"
                      className="space-y-2 border border-theme-500/20 p-3"
                    >
                      <div className="flex items-center justify-between text-[9px] uppercase tracking-widest text-theme-500/60">
                        <span className="flex items-center gap-2">
                          <Loader2 size={12} className="animate-spin" />
                          {PHASE_LABELS[viz.progress?.phase ?? "prepare"] ??
                            "生成中"}
                        </span>
                        <span className="tabular-nums text-theme-300">
                          {Math.round(progressPercent)}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full bg-theme-500/10">
                        <div
                          className="h-full bg-theme-500 transition-all duration-300"
                          style={{ width: `${progressPercent}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[8px] uppercase tracking-widest text-theme-500/40 tabular-nums">
                          {viz.isGenerating
                            ? `生成中... (${elapsedSec}秒経過)`
                            : "完了処理中..."}
                        </span>
                        <button
                          type="button"
                          onClick={() => void viz.cancel()}
                          disabled={!viz.isGenerating}
                          className="border border-red-500/30 px-2 py-1 text-[8px] uppercase tracking-widest text-red-300/80 hover:bg-red-500/10 disabled:opacity-40"
                        >
                          キャンセル
                        </button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      className="w-full"
                      disabled={!canGenerate}
                      onClick={() => void handleGenerate()}
                    >
                      <Sparkles size={14} className="mr-2" />
                      552×552 で生成する
                    </Button>
                  )}

                  {successResult?.outputPath && (
                    <div className="space-y-2 border border-green-500/30 bg-green-500/5 p-3 text-[10px] text-green-300/90">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 size={14} />
                        動画を保存しました
                      </div>
                      <p className="break-all text-[9px] text-green-200/70">
                        {successResult.outputPath}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void visualizerApi.openOutput(
                              successResult.outputPath as string,
                              "folder",
                            )
                          }
                          className="inline-flex items-center gap-1.5 border border-green-500/30 px-2 py-1 text-[8px] uppercase tracking-widest text-green-200/80 hover:bg-green-500/10"
                        >
                          <FolderOpen size={11} />
                          フォルダを開く
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void visualizerApi.openOutput(
                              successResult.outputPath as string,
                              "play",
                            )
                          }
                          className="inline-flex items-center gap-1.5 border border-green-500/30 px-2 py-1 text-[8px] uppercase tracking-widest text-green-200/80 hover:bg-green-500/10"
                        >
                          <Play size={11} />
                          再生する
                        </button>
                        <button
                          type="button"
                          onClick={() => viz.resetResult()}
                          className="border border-theme-500/30 px-2 py-1 text-[8px] uppercase tracking-widest text-theme-500/70 hover:border-theme-500/60 hover:text-white"
                        >
                          もう一度生成
                        </button>
                      </div>
                    </div>
                  )}

                  <p className="text-[8px] leading-relaxed text-theme-500/30 uppercase tracking-widest">
                    画像の枠をドラッグして位置を調整、ホイールでズームできます。
                    左上・右下のHUDセーフエリアに主役を置かないでください。
                  </p>
                </div>
              </div>
            )}
          </TabsContent>
        </Tabs>

        <button
          type="button"
          onClick={handleClose}
          className="sr-only"
          aria-label="閉じる"
        />
      </DialogContent>
    </Dialog>
  );
};

export default PreviewDownloadModal;
