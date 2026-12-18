import { useEffect, useState, useRef, useMemo, useCallback } from "react";
import usePlayer from "@/hooks/player/usePlayer";
import useVolumeStore from "@/hooks/stores/useVolumeStore";
import usePlaybackStateStore, {
  POSITION_SAVE_INTERVAL_MS,
} from "@/hooks/stores/usePlaybackStateStore";
import useAudioTimeStore from "@/hooks/stores/useAudioTimeStore";
import { isLocalFilePath, toFileUrl } from "@/libs/songUtils";
import { formatTime } from "@/libs/utils";
import { Song } from "@/types";
import { AudioEngine } from "@/libs/audio/AudioEngine";
import useLatestRef from "@/hooks/utils/useLatestRef";
import { createAudioErrorHandler } from "@/hooks/audio/audioErrorHandler";

/**
 * AudioEngineシングルトンを使用するオーディオプレイヤーフック
 * ページ遷移でもaudio要素が消えないため、再生が継続される
 */
const useAudioPlayer = (songUrl: string, song?: Song) => {
  const engine = AudioEngine.getInstance();

  // クライアントサイドで初期化（サーバーサイドでは実行されない）
  if (!engine.isInitialized) {
    engine.initialize();
  }

  const isLocalFile = useMemo(() => isLocalFilePath(songUrl), [songUrl]);

  // 再生対象の audio 要素（ローカル / オンライン共に Web Audio 経由）
  const audio = engine.audio;

  // マウント時にエンジンの状態を引き継ぐ（リマウント対策の核心）
  const [isPlaying, setIsPlaying] = useState(() =>
    audio ? !audio.paused : false
  );
  const [duration, setDuration] = useState(() =>
    audio ? audio.duration || 0 : 0
  );

  // マウント時の現在時刻を軽量ストアへ同期
  useEffect(() => {
    if (audio) {
      useAudioTimeStore.getState().setCurrentTime(audio.currentTime || 0);
    }
  }, [audio]);

  const activeId = usePlayer((state) => state.activeId);
  const ids = usePlayer((state) => state.ids);
  const setId = usePlayer((state) => state.setId);
  const getNextSongId = usePlayer((state) => state.getNextSongId);
  const getPreviousSongId = usePlayer((state) => state.getPreviousSongId);
  const toggleRepeatAction = usePlayer((state) => state.toggleRepeat);
  const toggleShuffleAction = usePlayer((state) => state.toggleShuffle);
  const isRepeating = usePlayer((state) => state.isRepeating);
  const isShuffling = usePlayer((state) => state.isShuffling);

  const volume = useVolumeStore((state) => state.volume);
  const savePlaybackState = usePlaybackStateStore(
    (state) => state.savePlaybackState
  );
  const updatePosition = usePlaybackStateStore(
    (state) => state.updatePosition
  );
  const savedSongId = usePlaybackStateStore((state) => state.songId);
  const playbackStateHydrated = usePlaybackStateStore(
    (state) => state.hasHydrated
  );
  const isRestoring = usePlaybackStateStore((state) => state.isRestoring);
  const setIsRestoring = usePlaybackStateStore((state) => state.setIsRestoring);

  const lastSaveTimeRef = useRef<number>(0);
  const hasRestoredRef = useRef<boolean>(false);

  // useLatestRef: イベントリスナー内から最新の状態を参照するため
  const isRestoringRef = useLatestRef(isRestoring);
  const activeIdRef = useLatestRef(activeId);
  const idsRef = useLatestRef(ids);
  const savePlaybackStateRef = useLatestRef(savePlaybackState);
  const volumeRef = useLatestRef(volume);

  // audio.loopをisRepeatingと同期（リピート時はブラウザネイティブで処理）
  useEffect(() => {
    if (audio) {
      audio.loop = isRepeating;
    }
  }, [isRepeating, audio]);

  const handlePlay = useCallback(() => {
    if (isRestoring) {
      setIsRestoring(false);
    }
    // ユーザー操作の同期コンテキストで AudioContext を resume（suspended のままだと無音になる）
    void Promise.resolve(engine.resumeContext?.()).catch(() => {});
    setIsPlaying((prev) => !prev);
  }, [isRestoring, setIsRestoring, engine]);

  const handleSeek = useCallback(
    (time: number) => {
      if (audio) {
        audio.currentTime = time;
        useAudioTimeStore.getState().setCurrentTime(time);
        const currentActiveId = activeIdRef.current;
        if (currentActiveId) {
          savePlaybackStateRef.current?.(
            currentActiveId,
            time,
            idsRef.current ?? undefined
          );
        }
      }
    },
    [audio, activeIdRef, idsRef, savePlaybackStateRef]
  );

  const onPlayNext = useCallback(() => {
    const nextSongId = getNextSongId();
    if (nextSongId) {
      setId(nextSongId);
    }
  }, [getNextSongId, setId]);

  const onPlayNextRef = useRef(onPlayNext);
  useEffect(() => {
    onPlayNextRef.current = onPlayNext;
  }, [onPlayNext]);

  // エラーハンドラー（テスト可能な純粋関数に分離）
  const errorHandlerRef = useRef(
    createAudioErrorHandler({
      maxConsecutiveErrors: 3,
      skipDelayMs: 500,
      setIsPlaying,
      onPlayNext: () => onPlayNextRef.current(),
    })
  );

  useEffect(() => {
    const handler = errorHandlerRef.current;
    return () => {
      handler.cleanup();
    };
  }, []);

  const onPlayPrevious = useCallback(() => {
    if (isRepeating && audio) {
      audio.currentTime = 0;
    } else {
      const prevSongId = getPreviousSongId();
      if (prevSongId) {
        setId(prevSongId);
      }
    }
  }, [isRepeating, audio, getPreviousSongId, setId]);

  const toggleRepeat = useCallback(() => {
    toggleRepeatAction();
  }, [toggleRepeatAction]);

  const toggleShuffle = useCallback(() => {
    toggleShuffleAction();
  }, [toggleShuffleAction]);

  // 再生/停止の同期
  useEffect(() => {
    if (!audio) return;
    let cancelled = false;

    const sync = async () => {
      // Web Audio 経由のため context が suspended だと play 成功しても無音になる
      if (isPlaying && engine.context?.state === "suspended") {
        try {
          await engine.resumeContext();
        } catch (e) {
          console.error("[useAudioPlayer] resumeContext failed:", e);
        }
      }
      if (cancelled || !audio) return;

      if (isPlaying && audio.paused) {
        try {
          await audio.play();
        } catch (e) {
          console.error("[useAudioPlayer] play() failed:", e);
          setIsPlaying(false);
        }
      } else if (!isPlaying && !audio.paused) {
        audio.pause();
      }
    };

    void sync();
    return () => {
      cancelled = true;
    };
  }, [isPlaying, audio, engine]);

  // イベントリスナー
  useEffect(() => {
    if (!audio) return;

    const handleTimeUpdate = () =>
      useAudioTimeStore.getState().setCurrentTime(audio.currentTime);
    const handleLoadedMetadata = () => setDuration(audio.duration);
    // audio.loop=true の時は ended イベントが発火しないため、次曲処理のみ
    const handleEnded = () => {
      onPlayNextRef.current();
    };
    const handleCanPlayThrough = () => {
      // 連続エラーカウンターをリセット
      errorHandlerRef.current.resetErrors();
      // アプリ起動時の復元中は自動再生しない
      if (isRestoringRef.current) return;
      // 曲がロードされたら再生開始（context resume を先に）
      void (async () => {
        if (engine.context?.state === "suspended") {
          try {
            await engine.resumeContext?.();
          } catch (e) {
            console.error("[useAudioPlayer] resumeContext failed:", e);
          }
        }
        if (audio.paused) {
          try {
            await audio.play();
          } catch (e) {
            console.error("[useAudioPlayer] auto play() failed:", e);
          }
        }
      })();
    };
    const handlePlay = () => {
      setIsPlaying(true);
      void Promise.resolve(engine.resumeContext?.()).catch(() => {});
    };
    const handlePause = () => {
      setIsPlaying(false);
      engine.scheduleSuspend?.();
      const currentActiveId = activeIdRef.current;
      if (currentActiveId) {
        savePlaybackStateRef.current?.(
          currentActiveId,
          audio.currentTime,
          idsRef.current ?? undefined
        );
      }
    };
    const handleError = (e: Event) => {
      const mediaError = audio.error;
      console.error("Audio error:", {
        code: mediaError?.code,
        message: mediaError?.message,
        src: audio.src,
        event: e,
      });
      errorHandlerRef.current.handleError();
    };

    audio.addEventListener("timeupdate", handleTimeUpdate);
    audio.addEventListener("loadedmetadata", handleLoadedMetadata);
    audio.addEventListener("ended", handleEnded);
    audio.addEventListener("canplaythrough", handleCanPlayThrough);
    audio.addEventListener("play", handlePlay);
    audio.addEventListener("pause", handlePause);
    audio.addEventListener("error", handleError);

    return () => {
      audio.removeEventListener("timeupdate", handleTimeUpdate);
      audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
      audio.removeEventListener("ended", handleEnded);
      audio.removeEventListener("canplaythrough", handleCanPlayThrough);
      audio.removeEventListener("play", handlePlay);
      audio.removeEventListener("pause", handlePause);
      audio.removeEventListener("error", handleError);
    };
  }, [audio, engine, activeIdRef, idsRef, savePlaybackStateRef, isRestoringRef]);

  // ボリューム適用
  useEffect(() => {
    if (audio) {
      audio.volume = volume;
    }
  }, [volume, audio]);

  // 曲のロード（リマウント対策: 同一曲ならスキップ）
  useEffect(() => {
    if (!songUrl || !song?.id) return;

    const newSongId = String(song.id);

    // Web Audio 経由（EQ 等）で再生。crossOrigin は src より先に設定する
    engine.attachWebAudio();
    const el = engine.audio;
    if (!el) return;

    // 同一曲なら再設定をスキップ
    if (engine.currentSongId === newSongId && el.src !== "") {
      return;
    }

    engine.cancelScheduledSuspend?.();
    engine.currentSongId = newSongId;
    errorHandlerRef.current.resetErrors();

    // MediaElementSource 用。これを外すと media が tainted になり無音になる
    el.crossOrigin = "anonymous";
    el.currentTime = 0;
    useAudioTimeStore.getState().setCurrentTime(0);
    el.volume = volumeRef.current ?? 0.5;

    if (isLocalFile) {
      const localUrl = toFileUrl(songUrl);
      if (!localUrl) {
        console.error("[useAudioPlayer] Invalid local file path:", songUrl);
        return;
      }
      el.src = localUrl;
    } else {
      el.src = songUrl;
    }
  }, [songUrl, isLocalFile, song?.id, engine, volumeRef]);

  // 再生位置の自動保存
  useEffect(() => {
    if (!isPlaying || !audio) return;

    const interval = setInterval(() => {
      const currentActiveId = activeIdRef.current;
      if (currentActiveId) {
        const now = Date.now();
        if (now - lastSaveTimeRef.current >= POSITION_SAVE_INTERVAL_MS) {
          updatePosition(audio.currentTime);
          lastSaveTimeRef.current = now;
        }
      }
    }, POSITION_SAVE_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [isPlaying, activeIdRef, updatePosition, audio]);

  // ページ離脱時に再生位置を保存
  useEffect(() => {
    const handleBeforeUnload = () => {
      const currentActiveId = activeIdRef.current;
      if (audio && currentActiveId) {
        savePlaybackStateRef.current?.(
          currentActiveId,
          audio.currentTime,
          idsRef.current ?? undefined
        );
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [audio, activeIdRef, idsRef, savePlaybackStateRef]);

  // 保存された再生位置から復元
  useEffect(() => {
    if (
      !audio ||
      !playbackStateHydrated ||
      hasRestoredRef.current ||
      !savedSongId ||
      !activeId
    ) {
      return;
    }

    const savedPosition = usePlaybackStateStore.getState?.()?.position ?? 0;

    if (savedSongId === activeId && savedPosition > 0) {
      const handleCanPlay = () => {
        if (!hasRestoredRef.current && savedPosition > 0) {
          audio.currentTime = savedPosition;
          useAudioTimeStore.getState().setCurrentTime(savedPosition);
          hasRestoredRef.current = true;
        }
      };

      audio.addEventListener("canplay", handleCanPlay, { once: true });
      return () => audio.removeEventListener("canplay", handleCanPlay);
    }
  }, [
    audio,
    playbackStateHydrated,
    savedSongId,
    activeId,
  ]);

  const formattedDuration = useMemo(
    () => formatTime(duration),
    [duration]
  );

  return {
    formattedDuration,
    duration,
    isPlaying,
    isRepeating,
    isShuffling,
    handlePlay,
    handleSeek,
    onPlayNext,
    onPlayPrevious,
    toggleRepeat,
    toggleShuffle,
    isLocalFile,
  };
};

export default useAudioPlayer;
