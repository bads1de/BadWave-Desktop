import { useState, useRef, useCallback } from "react";
import { Song } from "@/types";
import usePlayer from "./usePlayer";
import { createClient } from "@/libs/supabase/client";
import usePlayHistory from "./usePlayHistory";
import { useNetworkStatus } from "@/hooks/utils/useNetworkStatus";
import { useDebouncedCallback } from "use-debounce";
import { getErrorMessage } from "@/libs/utils/error";

const DEFAULT_COOLDOWN = 1000;

/**
 * 曲の再生を管理するカスタムフック
 *
 * @param {Song[]} songs - 再生対象の曲リスト
 * @returns {function} 曲を再生する関数
 */
// プレイヤーの再生イベントを処理するカスタムフック
const useOnPlay = (songs: Song[]) => {
  const play = usePlayer((state) => state.play);
  const playSongWithData = usePlayer((state) => state.playSongWithData);
  const setId = usePlayer((state) => state.setId);
  const setIds = usePlayer((state) => state.setIds);
  const [supabase] = useState(() => createClient());
  const { isOnline } = useNetworkStatus();
  const lastPlayTimeRef = useRef<number>(0);
  const cooldownRef = useRef<boolean>(false);
  const pendingPlayRef = useRef<string | null>(null);
  const playHistory = usePlayHistory();

  // 最新の isOnline を取得するための ref
  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;

  // 再生処理のメイン関数
  const processPlay = useCallback(
    async (id: string) => {
      try {
        // 再生対象の曲を取得
        const targetSong = songs.find((song) => song.id === id);
        const allIds = songs.map((song) => song.id);

        // 曲データ、activeId、idsを同時に設定
        // これによりPlayer.tsxがレンダリングされる際にlocalSongが必ず利用可能になる
        if (targetSong) {
          playSongWithData(targetSong, allIds);
        } else {
          // 曲データがない場合は従来の方法でIDのみ設定
          setId(id);
          setIds(allIds);
        }

        // オフライン時はプレイカウント更新をスキップ
        // ref から最新の状態を取得
        if (isOnlineRef.current) {
          // 改善: 1回のRPC呼び出しでアトミックにカウントアップ
          const { error: rpcError } = await supabase.rpc(
            "increment_song_play_count",
            { song_id: id }
          );

          if (rpcError) {
            console.error("RPC Error:", rpcError);
            throw new Error(getErrorMessage(rpcError));
          }

          // 再生履歴を記録（Supabaseに保存するためオンライン時のみ）
          await playHistory.recordPlay(id);
        }
      } catch (error) {
        console.error("エラーが発生しました:", error);
      }
    },
    [playSongWithData, setId, setIds, songs, supabase, playHistory]
  );

  const onPlay = useCallback(
    async (id: string) => {
      const currentTime = Date.now();

      // クールダウン中の場合、再生をペンディングする
      if (cooldownRef.current) {
        pendingPlayRef.current = id;
        return;
      }

      // 前回の再生からクールダウン時間が経過していない場合、再生をペンディングする
      if (currentTime - lastPlayTimeRef.current < DEFAULT_COOLDOWN) {
        pendingPlayRef.current = id;
        return;
      }

      // クールダウンフラグを設定し、最終再生時間を更新
      cooldownRef.current = true;
      lastPlayTimeRef.current = currentTime;

      // 再生を開始し、処理を実行
      play();
      await processPlay(id);

      // クールダウン後の処理
      setTimeout(async () => {
        cooldownRef.current = false;
        if (pendingPlayRef.current) {
          const pendingId = pendingPlayRef.current;
          pendingPlayRef.current = null;
          await onPlay(pendingId);
        }
      }, DEFAULT_COOLDOWN);
    },
    [play, processPlay]
  );

  // デバウンスされた再生関数を返す（初回は即時実行、以降はデバウンス）
  return useDebouncedCallback(onPlay, DEFAULT_COOLDOWN, { leading: true, trailing: false });
};

export default useOnPlay;
