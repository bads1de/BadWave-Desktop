"use client";

import React from "react";
import { BsPauseFill, BsPlayFill } from "react-icons/bs";
import { AiFillStepBackward, AiFillStepForward } from "react-icons/ai";
import PlayerProgress from "@/components/player/PlayerProgress";

interface LyricsModalControlsProps {
  isPlaying: boolean;
  currentTime?: number;
  duration: number;
  formattedCurrentTime?: string;
  formattedDuration: string;
  handlePlay: () => void;
  handleSeek: (time: number) => void;
  onPlayPrevious: () => void;
  onPlayNext: () => void;
}

const LyricsModalControls: React.FC<LyricsModalControlsProps> = ({
  isPlaying,
  currentTime,
  duration,
  formattedCurrentTime,
  formattedDuration,
  handlePlay,
  handleSeek,
  onPlayPrevious,
  onPlayNext,
}) => {
  const Icon = isPlaying ? BsPauseFill : BsPlayFill;

  return (
    <div className="w-full px-8 py-4 bg-black/60 backdrop-blur-xl border-t border-white/5">
      {/* シークバー */}
      <PlayerProgress
        currentTime={currentTime}
        formattedCurrentTime={formattedCurrentTime}
        duration={duration}
        formattedDuration={formattedDuration}
        onSeek={handleSeek}
        className="flex items-center gap-3 mb-4"
        timeClassName="text-xs text-neutral-400 w-10 text-right tabular-nums"
        durationClassName="text-xs text-neutral-400 w-10 tabular-nums"
        seekbarClassName="flex-1 h-1"
      />

      {/* コントロールボタン */}
      <div className="flex items-center justify-center gap-8">
        {/* 前の曲 */}
        <button
          onClick={onPlayPrevious}
          className="text-neutral-400 hover:text-white transition-all duration-200 hover:scale-110"
          aria-label="Previous"
        >
          <AiFillStepBackward size={28} />
        </button>

        {/* 再生/一時停止 */}
        <button
          onClick={handlePlay}
          className="w-14 h-14 flex items-center justify-center rounded-full bg-white hover:bg-neutral-200 transition-all duration-200 hover:scale-105 shadow-lg shadow-white/20"
          aria-label={isPlaying ? "Pause" : "Play"}
        >
          <Icon size={28} className="text-black" />
        </button>

        {/* 次の曲 */}
        <button
          onClick={onPlayNext}
          className="text-neutral-400 hover:text-white transition-all duration-200 hover:scale-110"
          aria-label="Next"
        >
          <AiFillStepForward size={28} />
        </button>
      </div>
    </div>
  );
};

export default LyricsModalControls;

