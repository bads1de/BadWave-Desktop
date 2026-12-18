import { create } from "zustand";

interface AudioTimeStore {
  currentTime: number;
  setCurrentTime: (time: number) => void;
  reset: () => void;
}

/**
 * 再生中の現在時刻（~4Hz で更新）を隔離する軽量ストア。
 * PlayerContent 本体を再レンダリングさせず、シークバーと時刻表示のみが購読する。
 */
const useAudioTimeStore = create<AudioTimeStore>((set) => ({
  currentTime: 0,
  setCurrentTime: (time) =>
    set((state) => (state.currentTime === time ? state : { currentTime: time })),
  reset: () => set({ currentTime: 0 }),
}));

export default useAudioTimeStore;
