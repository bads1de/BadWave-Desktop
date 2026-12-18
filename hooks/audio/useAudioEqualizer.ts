import { useCallback, useEffect } from "react";
import useEqualizerStore from "@/hooks/stores/useEqualizerStore";
import { AudioEngine } from "@/libs/audio/AudioEngine";

/**
 * AudioEngineのイコライザーノードを制御するフック
 * ストアの状態変更をエンジンに反映する
 */
const useAudioEqualizer = () => {
  const isEnabled = useEqualizerStore((state) => state.isEnabled);
  const bands = useEqualizerStore((state) => state.bands);

  const engine = AudioEngine.getInstance();

  const applyEq = useCallback(() => {
    if (!engine.isInitialized) return;

    if (typeof engine.setEqualizer === "function") {
      engine.setEqualizer(
        isEnabled,
        bands.map((band) => band.gain)
      );
      return;
    }

    if (!engine.filters) return;

    engine.filters.forEach((filter, index) => {
      const band = bands[index];
      if (band) {
        filter.gain.value = isEnabled ? band.gain : 0;
      }
    });
  }, [bands, isEnabled, engine]);

  // ストアのゲイン変更を反映 & 初期化完了後に保存済みEQを適用
  useEffect(() => {
    applyEq();
    const unsubscribe = engine.subscribeInitialized?.(applyEq);
    return () => {
      unsubscribe?.();
    };
  }, [applyEq, engine]);

  return {
    isInitialized: engine.isInitialized,
  };
};

export default useAudioEqualizer;
