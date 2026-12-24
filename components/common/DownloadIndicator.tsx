"use client";

import { Song } from "@/types";
import useDownloadSong from "@/hooks/utils/useDownloadSong";
import { CloudDownload } from "lucide-react";

interface DownloadIndicatorProps {
  song: Song;
  size?: number;
  /** 親が既にダウンロード状態を解決済みの場合に渡し、重複IPCチェックを省略する */
  isDownloaded?: boolean;
}

const DownloadIndicator: React.FC<DownloadIndicatorProps> = ({
  song,
  size = 12,
  isDownloaded: isDownloadedProp,
}) => {
  const shouldSkipHook = typeof isDownloadedProp === "boolean";
  const { isDownloaded: hookIsDownloaded } = useDownloadSong(
    shouldSkipHook ? null : song,
  );
  const isDownloaded =
    isDownloadedProp ?? song.is_downloaded ?? hookIsDownloaded;

  if (!isDownloaded) return null;

  return (
    <div className="flex items-center text-theme-500 drop-shadow-[0_0_8px_rgba(var(--theme-500),0.6)]">
      <CloudDownload size={size} />
    </div>
  );
};

export default DownloadIndicator;
