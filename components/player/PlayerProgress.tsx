"use client";

import React, { useMemo } from "react";
import useAudioTimeStore from "@/hooks/stores/useAudioTimeStore";
import { formatTime } from "@/libs/utils";
import SeekBar from "./Seekbar";

interface PlayerProgressProps {
  duration: number;
  formattedDuration: string;
  onSeek: (time: number) => void;
  className?: string;
  timeClassName?: string;
  durationClassName?: string;
  seekbarClassName?: string;
  /** テスト等で外部から明示指定する場合のオーバーライド */
  currentTime?: number;
  formattedCurrentTime?: string;
}

/**
 * 再生位置（currentTime）の購読をここに閉じ込めるプログレスバー＋時刻表示コンポーネント
 */
const PlayerProgress: React.FC<PlayerProgressProps> = React.memo(
  ({
    duration,
    formattedDuration,
    onSeek,
    className = "flex items-center gap-x-4 w-full",
    timeClassName = "w-[60px] text-right tabular-nums",
    durationClassName = "w-[60px] text-left tabular-nums",
    seekbarClassName = "flex-1 h-1",
    currentTime,
    formattedCurrentTime,
  }) => {
    const storeCurrentTime = useAudioTimeStore((state) => state.currentTime);
    const effectiveTime = currentTime ?? storeCurrentTime;
    const effectiveFormattedTime = useMemo(
      () => formattedCurrentTime ?? formatTime(effectiveTime),
      [formattedCurrentTime, effectiveTime],
    );

    return (
      <div className={className}>
        <span className={timeClassName}>{effectiveFormattedTime}</span>
        <SeekBar
          currentTime={effectiveTime}
          duration={duration}
          onSeek={onSeek}
          className={seekbarClassName}
        />
        <span className={durationClassName}>{formattedDuration}</span>
      </div>
    );
  },
);

PlayerProgress.displayName = "PlayerProgress";

export default PlayerProgress;
