import React, { useEffect, useRef, useState, memo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import Image from "next/image";
import useAudioWaveStore from "@/hooks/audio/useAudioWave";
import { DURATIONS } from "@/constants";

/**
 * オーディオ波形コンポーネントのプロパティ型定義
 */
interface AudioWaveformProps {
  audioUrl: string; // 再生するオーディオファイルのURL
  isPlaying: boolean; // 再生中かどうかの状態
  onPlayPause: () => void; // 再生/一時停止ボタンが押されたときのコールバック
  onEnded: () => void; // 再生が終了したときのコールバック
  primaryColor: string; // 波形のメインカラー
  secondaryColor: string; // 波形のサブカラー
  imageUrl: string; // カバー画像のURL
  songId: string; // 曲のID
}

/**
 * オーディオ波形を表示するコンポーネント
 * オーディオの周波数データを取得し、キャンバスにリアルタイムな波形を描画します
 * 再生終了時にはカバー画像を表示します
 */
const AudioWaveform = ({
  primaryColor = "#00ff87", // デフォルトのメインカラー
  secondaryColor = "#60efff", // デフォルトのサブカラー
  imageUrl,
  audioUrl,
  songId,
  onPlayPause,
  onEnded,
  isPlaying: externalIsPlaying,
}: AudioWaveformProps) => {
  // キャンバスとアニメーションの参照
  const canvasRef = useRef<HTMLCanvasElement>(null); // 波形描画用キャンバスの参照
  const animationRef = useRef<number | undefined>(undefined); // アニメーションフレームIDの参照
  const mousePositionRef = useRef({ x: 0, y: 0 }); // マウス位置（再レンダリング回避）

  // 状態管理
  const [isTransitioning, setIsTransitioning] = useState(false); // トランジション中かどうか

  const {
    analyser,
    currentTime,
    duration,
    isPlaying,
    isEnded,
    play,
    pause,
    initializeAudio,
    cleanup,
    setIsEnded,
  } = useAudioWaveStore();

  const drawStateRef = useRef({
    analyser,
    currentTime,
    duration,
    primaryColor,
    secondaryColor,
  });
  drawStateRef.current = {
    analyser,
    currentTime,
    duration,
    primaryColor,
    secondaryColor,
  };

  /**
   * 外部の再生状態と内部の再生状態を同期させる
   */
  useEffect(() => {
    if (externalIsPlaying !== isPlaying) {
      if (externalIsPlaying) {
        play();
      } else {
        pause();
      }
    }
  }, [externalIsPlaying, isPlaying, play, pause]);

  /**
   * 再生状態が変化したときの処理
   * 再生が開始されたら再生開始フラグをセット
   */
  useEffect(() => {
    if (isPlaying) {
      setIsEnded(false); // 再生が開始されたら終了フラグをリセット
    }
  }, [isPlaying, setIsEnded]);

  /**
   * 再生終了状態が変化したときの処理
   * 再生が終了したらコールバックを呼び出す
   */
  useEffect(() => {
    if (isEnded) {
      // 親コンポーネントに再生終了を通知
      if (onEnded) {
        onEnded();
      }
    }
  }, [isEnded, onEnded]);

  /**
   * コンポーネントのマウント時と依存値変更時の処理
   * オーディオを初期化し、アンマウント時にクリーンアップ
   */
  useEffect(() => {
    initializeAudio(audioUrl, songId);
    return () => {
      cleanup();
    };
  }, [songId, initializeAudio, audioUrl, cleanup]);

  /**
   * 再生状態が変化したときの描画処理
   * 再生中は波形を描画し、停止・アンマウント時はアニメーションをキャンセル
   */
  useEffect(() => {
    if (!isPlaying) {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
        animationRef.current = undefined;
      }
      return;
    }

    setIsTransitioning(false);

    const draw = () => {
      const {
        analyser: currentAnalyser,
        currentTime: time,
        duration: totalDuration,
        primaryColor: pColor,
        secondaryColor: sColor,
      } = drawStateRef.current;

      if (!canvasRef.current || !currentAnalyser) return;

      const canvas = canvasRef.current;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const bufferLength = currentAnalyser.frequencyBinCount;
      const dataArray = new Uint8Array(bufferLength);
      currentAnalyser.getByteFrequencyData(dataArray);

      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const bgGradient = ctx.createLinearGradient(0, 0, canvas.width, 0);
      bgGradient.addColorStop(0, "rgba(0, 0, 0, 0.8)");
      bgGradient.addColorStop(1, "rgba(0, 0, 0, 0.6)");
      ctx.fillStyle = bgGradient;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const centerY = canvas.height / 2;
      const barWidth = (canvas.width / bufferLength) * 2;
      let x = 0;

      for (let i = 0; i < bufferLength; i++) {
        const barHeight = (dataArray[i] / 255) * (canvas.height / 2);
        const distanceFromMouse = Math.abs(x - mousePositionRef.current.x);
        const heightMultiplier = Math.max(
          1,
          1.5 - distanceFromMouse / (canvas.width / 4)
        );
        const adjustedHeight = barHeight * heightMultiplier;

        const gradient = ctx.createLinearGradient(
          x,
          centerY - adjustedHeight,
          x,
          centerY + adjustedHeight
        );
        gradient.addColorStop(0, pColor);
        gradient.addColorStop(1, sColor);

        ctx.beginPath();
        ctx.fillStyle = gradient;
        ctx.moveTo(x, centerY - adjustedHeight);
        ctx.lineTo(x + barWidth, centerY - adjustedHeight);
        ctx.lineTo(x + barWidth, centerY);
        ctx.lineTo(x, centerY);
        ctx.closePath();
        ctx.fill();

        ctx.beginPath();
        ctx.fillStyle = gradient;
        ctx.moveTo(x, centerY);
        ctx.lineTo(x + barWidth, centerY);
        ctx.lineTo(x + barWidth, centerY + adjustedHeight);
        ctx.lineTo(x, centerY + adjustedHeight);
        ctx.closePath();
        ctx.fill();

        ctx.shadowBlur = 10;
        ctx.shadowColor = pColor;

        x += barWidth + 1;
      }

      const progress = totalDuration > 0 ? time / totalDuration : 0;
      ctx.beginPath();
      ctx.strokeStyle = pColor;
      ctx.lineWidth = 2;
      ctx.moveTo(0, canvas.height - 5);
      ctx.lineTo(canvas.width * progress, canvas.height - 5);
      ctx.stroke();

      animationRef.current = requestAnimationFrame(draw);
    };

    if (animationRef.current) {
      cancelAnimationFrame(animationRef.current);
    }
    draw();

    return () => {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
        animationRef.current = undefined;
      }
    };
  }, [isPlaying]);

  /**
   * マウス移動時のハンドラー
   */
  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    mousePositionRef.current = {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  /**
   * アニメーション終了時のハンドラー
   * 再生終了時にオーディオをリセットし、次の再生の準備をする
   */
  const handleExitComplete = async () => {
    if (isEnded) {
      // オーディオをリセットして再初期化
      cleanup();
      await initializeAudio(audioUrl, songId);

      // 状態をリセット
      setIsEnded(false);

      // キャンバスのアニメーションをリセット
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
        animationRef.current = undefined;
      }
    }
  };

  /**
   * コンポーネントのレンダリング
   * 再生状態に応じて波形またはカバー画像を表示
   */
  return (
    <div className="absolute inset-0 bg-black/40 backdrop-blur-sm overflow-hidden">
      {/* アニメーション付きのコンテンツ切り替え */}
      <AnimatePresence mode="wait" onExitComplete={handleExitComplete}>
        {/* 再生終了時はカバー画像を表示 */}
        {isEnded && !isPlaying ? (
          <motion.div
            key="image"
            initial={{ opacity: 0, scale: 1.1 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.9 }}
            transition={{ duration: DURATIONS.NORMAL }}
            className="relative h-full w-full"
          >
            <Image
              fill
              src={imageUrl}
              alt="Cover"
              className="object-cover opacity-40"
              sizes="100vw"
            />
          </motion.div>
        ) : (
          /* 再生中は波形を表示 */
          <motion.div
            key="waveform"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 1.1 }}
            transition={{ duration: DURATIONS.NORMAL }}
            className="relative h-full"
          >
            {/* 波形描画用キャンバス */}
            <canvas
              ref={canvasRef}
              width={1000}
              height={200}
              className={`w-full h-full cursor-pointer transition-all duration-500 ${
                isTransitioning ? "opacity-0" : "opacity-100"
              }`}
              onClick={() => {
                if (isPlaying) {
                  pause();
                } else {
                  play();
                }
                // 親コンポーネントに再生/一時停止を通知
                if (onPlayPause) {
                  onPlayPause();
                }
              }} // クリックで再生/一時停止切り替え
              onMouseMove={handleMouseMove} // マウス移動でインタラクティブな効果
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

// メモ化されたコンポーネントをエクスポート
export default memo(AudioWaveform);
