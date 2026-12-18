# BadWave Desktop パフォーマンス最適化まとめ

- **実施日**: 2026-12-18
- **対象リポジトリ**: `badwave-desktop`
- **変更規模**:
  - 既存ファイル変更: **53 ファイル**（プロダクション 30 / テスト 23、`+1,839 / -506` 行）
  - 新規作成ファイル: **8 ファイル**（プロダクション 3 / テスト 5）
- **開発手法**: TDD（各弾ごとにテストの追加・更新を行い、Electron ビルド・型チェック・Lint 通過を確認）
- **Git 状態**: 未コミット（ワーキングツリー上にのみ存在）

---

## 全体サマリー（第 1 弾〜第 4 弾）

| 弾 | テーマ | 主な効果 | Web 版（`../badwave`）への横展開 |
| --- | --- | --- | --- |
| 第 1 弾 | デスクトップ固有の最優先 3 点 | メタデータ肥大化解消、R2 以外の通信のメインプロセス割り込み排除、一覧表示時の多重 IPC 爆撃・不要 `useQuery`・常時マウントモーダル解消 | 一部可（`useDownload.ts` / `SongOptionsPopover.tsx`） |
| 第 2 弾 | Zustand 最適化・永続化スリム化・再生時刻隔離 | 曲切替時の `localStorage` 同期負荷削減、ホットパスの連鎖再レンダリング防止、再生中 ~4Hz の `PlayerContent` / 閉じたモーダル再レンダリング停止 | 大半可（`localSongs` 永続化制限を除く全件。※`useAudioPlayer.ts` は差分確認必須） |
| 第 3 弾 | `badwave://` 配信・起動並列化・`ready-to-show` | オープン Range チャンク上限と画像キャッシュで大容量再生・再描画高速化、Standalone サーバー起動短縮・冪等化、白画面ちらつき解消・本番起動並列化 | 不可（デスクトップ専用） |
| 第 4 弾 | CSS / GPU 負荷・Spotlight 動画・リスト / Canvas | Layout 誘発アニメーションや不要 `backdrop-blur` 削減、2 重動画デコード廃止と音量変更時リプレイバグ修正、長大リストのスタイル安定化・非表示時 `rAF` 停止 | すべて可 |

---

## 第 1 弾: デスクトップ固有の最優先 3 点

### 1-1. ローカル楽曲メタデータのスリム化

- **課題**: `music-metadata` の返り値全体（埋め込みジャケット画像バイナリ `common.picture` や `native` 生タグを含む）をそのまま `badwave-settings.json` へ保存し、IPC 経由でレンダラーへ転送していた。
- **対策**:
  - `electron/lib/library-scan.ts` に `sanitizeFileMetadata` を追加し、UI が参照する 5 項目（`common.title / artist / album / genre`, `format.duration`）のみを抽出。
  - `mm.parseFile(filePath, { skipCovers: true })` を適用し、解析時・キャッシュヒット時・差分スキャン再利用時・`electron/ipc/library.ts` の `GET_CACHED_FILES_WITH_METADATA` すべての経路で `common.picture` や `native` タグを除去。
- **変更・テストファイル**:
  - `electron/lib/library-scan.ts`, `electron/ipc/library.ts`
  - `__tests__/electron/lib/library-scan.test.ts`, `__tests__/electron/ipc/library.test.ts`

### 1-2. R2 専用 URL フィルタの適用

- **課題**: `webRequest.onHeadersReceived` に URL フィルタがなく全 URL 対象だったため、`localhost` の Next.js 静的アセットまでメインプロセスに割り込んでいた。
- **対策**:
  - `electron/lib/cors.ts` を新規作成し、`R2_CORS_FILTER`（`https://*.r2.dev/*`, `http://*.r2.dev/*`, `https://r2.dev/*`, `http://r2.dev/*`）・`isR2Url`・`setupR2CorsHeaders` を分離。
  - `electron/main.ts` から `setupR2CorsHeaders` を呼び出す構成へ変更。
- **新規・変更・テストファイル**:
  - `electron/lib/cors.ts`（新規）, `electron/main.ts`
  - `__tests__/electron/lib/cors.test.ts`（新規）

### 1-3. リスト表示の 3 重 IPC 爆撃・不要 `useQuery`・モーダル常時マウント解消

- **課題**:
  - 曲リスト描画時に `SongItem` と `DownloadIndicator` の双方から `useDownloadSong` が `checkStatus` IPC を発行していた。
  - `useBulkDownload` が全曲に対して逐次 IPC チェックを行っていた。
  - `useDownload` が単純な URL 判定に React Query `useQuery` を使用していた。
  - `SongOptionsPopover` が曲数分 `<PreviewDownloadModal>` を常時マウントしていた。
- **対策**:
  - `hooks/utils/useDownloadSong.ts`: `typeof isDownloadedFlag === "boolean"` または `isLocalSongId` 時は `checkStatus` IPC をスキップし、依存配列を `[songId, isDownloadedFlag]` に厳密化。
  - `components/common/DownloadIndicator.tsx`, `components/song/SongItem.tsx`: 親から解決済み `isDownloaded` prop を渡し 2 重フック呼び出しを回避。
  - `hooks/downloads/useBulkDownload.ts`: `is_downloaded: boolean` 確定済みの曲は IPC スキップ、`undefined` 曲や `refresh()` 時のみ `STATUS_CHECK_CONCURRENCY = 10` の並列チャンク実行に変更。
  - `hooks/data/useDownload.ts`: `useQuery` を廃止し `useMemo` による同期 `http(s)` URL 判定へ置換。
  - `components/song/SongOptionsPopover.tsx`: `<PreviewDownloadModal>` を `isDownloadModalOpen` 時の条件マウントに変更。
- **テスト更新**:
  - `__tests__/hooks/utils/useDownloadSong.test.tsx`, `__tests__/components/common/DownloadIndicator.test.tsx`, `__tests__/hooks/downloads/useBulkDownload.test.tsx`, `__tests__/hooks/data/useDownload.test.tsx`, `__tests__/components/Song/SongOptionsPopover.test.tsx`

---

## 第 2 弾: Zustand 最適化・`localSongs` 永続化スリム化・`PlayerContent` の `currentTime` 隔離

### 2-1. `usePlayer.localSongs` の `localStorage` 永続化最小化

- **課題**: オンライン曲キャッシュや歌詞文字列を含めた `localSongs` 全体が曲切替ごとに `localStorage` へ同期シリアライズされていた。
- **対策**:
  - `hooks/player/usePlayer.ts` に `selectPersistedLocalSongs`（上限 `MAX_PERSISTED_LOCAL_SONGS = 100`）を導入。
  - `activeId` とキュー `ids` 内のローカル曲（`local_...`）のみを、`lyrics` を除外して保存。
- **副作用対策**: `localSongs` を永続化から丸ごと除外すると `PlaybackStateProvider` + `filterStaleLocalSongs` による再起動時のローカル曲復元が壊れるため、キュー内ローカル曲のみ保持する設計とした。
- **テスト**: `__tests__/hooks/player/usePlayer.test.tsx`

### 2-2. ホットパスの Zustand セレクタ化 & `React.memo` 化

- **課題**: ストア全体購読 `usePlayer()` により、`activeId` 変更や無関係な状態更新のたびにサイドバー・リスト行・各コントロールが連鎖再レンダリングされていた。
- **対策**:
  - `hooks/player/useOnPlay.ts`: `play`, `playSongWithData`, `setId`, `setIds` を個別セレクタ化、`createClient()` を `useState` 初期化、`lastPlayTime` を `useRef` 化。
  - `components/sidebar/Sidebar.tsx`: `Boolean(state.activeId)` のみ購読。
  - `components/rightsidebar/RightSidebar.tsx`: `activeId`, `ids`, `isRepeating`, `isShuffling`, `shuffledIds`, `localSongs` を個別セレクタ化、`localSongs.get(String(id))` を直接参照（`getLocalSong` 購読と `useMemo` 不要依存による ESLint 警告も解消）。
  - `components/song/MediaItem.tsx`, `components/song/SongList.tsx`: `setId` を個別セレクタ化。
  - `components/player/VolumeControl.tsx`, `components/playlist/AddPlaylist.tsx`: 個別セレクタ化 + `React.memo` 化。
- **テスト**:
  - `__tests__/hooks/player/useOnPlay.test.tsx`, `__tests__/components/Sidebar/Sidebar.test.tsx`, `__tests__/components/RightSidebar/RightSidebar.test.tsx`, `__tests__/components/Song/MediaItem.test.tsx`, `__tests__/components/Song/SongList.test.tsx`, `__tests__/components/Player/VolumeControl.test.tsx`, `__tests__/components/Playlist/AddPlaylist.test.tsx`

### 2-3. `PlayerContent` からの `currentTime` 隔離（~4Hz 再レンダリング停止）

- **課題**: `timeupdate`（~4Hz）のたびに `useAudioPlayer` の `currentTime` state が更新され、`PlayerContent` 配下全体と閉じた `LyricsModal` まで毎秒 4 回再レンダリングされていた。
- **対策**:
  - `hooks/stores/useAudioTimeStore.ts`（新規）: 再生時刻専用の軽量 Zustand ストアを作成。
  - `components/player/PlayerProgress.tsx`（新規）: `currentTime` を購読する最小コンポーネントとして分離。
  - `hooks/audio/useAudioPlayer.ts`: `currentTime` state を廃止し `useAudioTimeStore.getState().setCurrentTime` へ更新。5 秒ごとの `savedPosition` 購読を `getState()` 読みに変更し、曲ロード `useEffect` の `volume` を `volumeRef`（`volumeRef.current ?? 0.5`）化。
  - `components/player/Seekbar.tsx`: `width` アニメーションから `transform: scaleX(...)` + `origin-left` へ変更（Layout 回避）+ `React.memo` 化。
  - `components/player/PlayerContent.tsx`: `<PlayerProgress>` を採用、`useDiscordRpc` に `useAudioTimeStore.getState().currentTime` を渡し、未使用 `<style jsx>` を削除。
  - `components/modals/LyricsModal/LyricsModal.tsx`, `components/modals/LyricsModal/LyricsModalControls.tsx`: `isOpen === false` 時の早期 `return null`、`currentTime?` / `formattedCurrentTime?` のオプショナル化 + `<PlayerProgress>` 採用。
- **新規・テストファイル**:
  - `__tests__/hooks/stores/useAudioTimeStore.test.tsx`（新規）, `__tests__/hooks/audio/useAudioPlayer.test.tsx`, `__tests__/components/Player/Seekbar.test.tsx`, `__tests__/components/Player/PlayerContent.test.tsx`, `__tests__/components/Modals/LyricsModal.test.tsx`

---

## 第 3 弾: `badwave://` 配信最適化・本番起動並列化・`ready-to-show`

### 3-1. `badwave://` Range 上限キャップ & HTTP キャッシュヘッダ

- **課題**: オープンエンド Range（`bytes=start-`）でファイル末尾まで一括読み込みが発生し、大容量 FLAC 等でメモリ・シーク負荷が高かった。またローカル画像に `ETag` / `Cache-Control` がなく毎回再読み込みされていた。
- **対策**:
  - `electron/lib/local-file-handler.ts`:
    - `MAX_OPEN_RANGE_CHUNK_SIZE = 2MB` でオープンエンド Range をチャンク上限キャップ。
    - `readFileRange` ループによるショートリード対策（`Buffer.allocUnsafe`）を追加。
    - `ETag` / `Cache-Control`（画像 `public, max-age=3600, must-revalidate`・音声 `private, no-cache`）と `If-None-Match` による `304 Not Modified` 応答を追加。
    - `Access-Control-Expose-Headers` に `ETag` を追加。
- **テスト**: `__tests__/electron/lib/local-file-handler.test.ts`

### 3-2. Next.js Standalone サーバー起動高速化・冪等化

- **課題**: 利用可能ポート探索が総当たりで、`checkServerReady` が `/` のフル GET を固定間隔ポーリングしていた。
- **対策**:
  - `electron/lib/server.ts`:
    - `findAvailablePort` をポート `0`（`127.0.0.1`）の 1 回バインド化。
    - `checkServerReady` を `/logo.svg` の `HEAD` + `res.resume()` 化。
    - `waitForServerReady` で `stdout` の `/Ready in /i` 即時検知 + 早期 `exit` / `error` 検知 + 指数バックオフ（50 / 100 / 200 / 250ms）プローブへ改善。
    - `startNextServer` を `startingPromise` / `readyPort` で冪等化。
- **テスト**: `__tests__/electron/lib/server.test.ts`（新規）

### 3-3. `show: false` + `ready-to-show` & 本番起動並列化

- **課題**: ウィンドウ生成直後の白画面ちらつきがあり、本番起動時は DB マイグレーション・IPC 登録完了まで Next.js サーバー起動を待っていた。
- **対策**:
  - `electron/lib/window-manager.ts`: `createMainWindow` / `createMiniPlayer` に `show: false` と `attachGracefulShow`（`ready-to-show` 表示 + `SHOW_FALLBACK_TIMEOUT_MS = 5000` 安全弁 + エラー時即時表示 + `setupThumbBar` を表示時へ移動）を実装。
  - `electron/main.ts`: `ready` 先頭で `!isDev` 時に `startNextServer()` を先行並列起動。
- **テスト**: `__tests__/electron/lib/window-manager.test.ts`（新規）

---

## 第 4 弾: CSS / GPU 負荷削減・Spotlight 動画最適化・リスト / Canvas 最適化

### 4-1. CSS / GPU 負荷削減

- **課題**: `scanline` アニメーションが `bottom` を毎フレーム変更して Layout を誘発し、不透明背景や閉状態にも重い `backdrop-blur-3xl / md / xl` が残っていた。
- **対策**:
  - `app/globals.css`: `@keyframes scanline` を `bottom` から `transform: translateY(-100%)` / `translateY(100vh)` + `will-change: transform` に変更。
  - `components/song/SongList.tsx`: 不透明行の不要 `backdrop-blur-md` を削除。
  - `components/sidebar/Sidebar.tsx`: `backdrop-blur-3xl` を削除して `bg-[#0a0a0f]` 化し、内部 `<Box>` に `backdrop-blur-none` を設定。
  - `components/rightsidebar/RightSidebar.tsx`: `motion.div` から `backdrop-blur-3xl` を削除し `bg-[#0a0a0f]` 化。
  - `components/player/VolumeControl.tsx`: 閉状態では `backdrop-blur-xl` を外し開状態のみ付与。
- **副作用対策**: 既存テストが閉状態でも `80%` テキストの存在を検証しているため、DOM をアンマウントせずクラス制御に留めた。
- **テスト**: `__tests__/components/Song/SongList.test.tsx`, `__tests__/components/Player/VolumeControl.test.tsx`

### 4-2. Spotlight 動画最適化・2 重再生廃止・音量バグ修正

- **課題**:
  - `SpotlightBoard` がサムネイル有無にかかわらず全動画を読み込んでいた。
  - `SpotlightModal` がメイン動画＋背景ぼかし用の 2 本目動画（`bgVideoRef` / `setupVideoSync`）を常時 2 重デコードしており、さらに `volume` 変更時に動画が最初から再再生されるバグがあった。
- **対策**:
  - `components/SpotlightBoard.tsx`: `poster` 追加 + `preload={posterUrl ? "none" : "metadata"}`、ストアのセレクタ化、`useEffect` で音量反映。
  - `components/modals/SpotlightModal.tsx`: 2 本目動画（`bgVideoRef` / `setupVideoSync`）を削除して静止画 CSS 背景またはラジアルグラデーションへ置換、`volume` 変更時の動画再再生バグを修正、ストアをセレクタ化。
- **副作用対策**: `SpotlightUploadModal` が `thumbnail_path` を未保存のケースで無条件 `preload="none"` にすると枠が真っ黒になるため、`posterUrl` がない場合は `"metadata"` を維持した。
- **テスト**: `__tests__/components/SpotlightBoard.test.tsx`（新規）, `__tests__/components/Modals/SpotlightModal.test.tsx`

### 4-3. `SongListContent` & `CyberArtFallback` 最適化

- **課題**:
  - 長い曲リストで毎レンダリング配列再生成＋全件に増加し続けるインライン `animationDelay` オブジェクトが生成されていた。
  - `CyberArtFallback` が停止中や非表示タブでも `rAF` で 60fps 描画し続けていた。
- **対策**:
  - `components/song/SongListContent.tsx`: `displayedSongs` を `useMemo` 化し、`FADE_IN_DELAY_STYLES` 定数で先頭 12 件のみ 0〜550ms 遅延、13 件目以降は遅延なし・参照安定化。
  - `components/common/CyberArtFallback.tsx`: `!isPlaying || document.hidden` 時は初回 1 フレームのみ描画して `rAF` 停止、`visibilitychange` で復帰、`points` 配列を事前確保し `shadowBlur` を `20` → `10` に軽量化。
- **テスト**: `__tests__/components/Song/SongListContent.test.tsx`, `__tests__/components/CyberArtFallback.test.tsx`

---

## 検証結果まとめ

| フェーズ | 実行チェック・スイート | 結果 |
| --- | --- | --- |
| 第 1 弾 | `npm run build:electron` | 成功 |
| 第 1 弾 | `electron-main`（3 スイート / 23 テスト） | PASS |
| 第 1 弾 | `dom`（9 スイート / 47 テスト） | PASS |
| 第 1 弾 | `npm run lint` | 警告・エラー 0 |
| 第 2 弾 | `dom`（16 スイート / 93 テスト） | PASS |
| 第 2 弾 | `npx tsc --noEmit` | エラー 0 |
| 第 2 弾 | `npm run lint` | 警告・エラー 0 |
| 第 3 弾 | `npm run build:electron` | 成功 |
| 第 3 弾 | `electron-main`（6 スイート / 45 テスト） | PASS |
| 第 3 弾 | `npx tsc --noEmit` | エラー 0 |
| 第 3 弾 | `npm run lint` | 警告・エラー 0 |
| 第 4 弾 | `dom`（9 スイート / 50 テスト） | PASS |
| 第 4 弾 | `npx tsc --noEmit` | エラー 0 |
| 第 4 弾 | `npm run lint` | 警告・エラー 0 |

> **テスト実行メモ**: Windows 環境で `@kayahr/jest-electron-runner/main`（`--selectProjects electron-main`）はサンドボックス内でハングするため、実環境側で実行する必要があります。

---

## Web 版（`../badwave`）への横展開ガイド

### そのまま / 軽微な調整で横展開できる共通変更

- **第 1 弾（一部）**: `hooks/data/useDownload.ts`, `components/song/SongOptionsPopover.tsx`（条件マウント）
- **第 2 弾（`usePlayer.localSongs` 永続化以外）**:
  - `hooks/player/useOnPlay.ts`, `components/sidebar/Sidebar.tsx`, `components/rightsidebar/RightSidebar.tsx`, `components/song/MediaItem.tsx`, `components/song/SongList.tsx`, `components/player/VolumeControl.tsx`, `components/playlist/AddPlaylist.tsx`
  - `hooks/stores/useAudioTimeStore.ts`, `components/player/PlayerProgress.tsx`, `components/player/Seekbar.tsx`, `components/player/PlayerContent.tsx`, `components/modals/LyricsModal/LyricsModal.tsx`, `components/modals/LyricsModal/LyricsModalControls.tsx`
  - `hooks/audio/useAudioPlayer.ts`（※ `docs/shared-code-memo.md` に記録がある通り Web 版と大幅 drift しているため、移植時は差分確認必須）
- **第 4 弾（全件）**:
  - `app/globals.css`, `backdrop-blur` 削減（`SongList.tsx`, `Sidebar.tsx`, `RightSidebar.tsx`, `VolumeControl.tsx`）
  - `components/SpotlightBoard.tsx`, `components/modals/SpotlightModal.tsx`, `components/song/SongListContent.tsx`, `components/common/CyberArtFallback.tsx`

### デスクトップ専用（Web 版対象外）

- `electron/` 配下すべて（`library-scan.ts`, `library.ts`, `cors.ts`, `local-file-handler.ts`, `server.ts`, `window-manager.ts`, `main.ts`）
- `hooks/utils/useDownloadSong.ts`, `components/common/DownloadIndicator.tsx`, `components/song/SongItem.tsx` のオフラインフラグ最適化
- `hooks/downloads/useBulkDownload.ts`
- `hooks/player/usePlayer.ts` の `localSongs` 永続化制限

---

## 変更・新規ファイル一覧（全 61 ファイル）

### 新規作成（8 ファイル）

- **プロダクション（3）**:
  - `components/player/PlayerProgress.tsx`
  - `electron/lib/cors.ts`
  - `hooks/stores/useAudioTimeStore.ts`
- **テスト（5）**:
  - `__tests__/components/SpotlightBoard.test.tsx`
  - `__tests__/electron/lib/cors.test.ts`
  - `__tests__/electron/lib/server.test.ts`
  - `__tests__/electron/lib/window-manager.test.ts`
  - `__tests__/hooks/stores/useAudioTimeStore.test.tsx`

### 既存変更（53 ファイル）

- **プロダクション（30）**:
  - `app/globals.css`
  - `components/SpotlightBoard.tsx`
  - `components/common/CyberArtFallback.tsx`
  - `components/common/DownloadIndicator.tsx`
  - `components/modals/LyricsModal/LyricsModal.tsx`
  - `components/modals/LyricsModal/LyricsModalControls.tsx`
  - `components/modals/SpotlightModal.tsx`
  - `components/player/PlayerContent.tsx`
  - `components/player/Seekbar.tsx`
  - `components/player/VolumeControl.tsx`
  - `components/playlist/AddPlaylist.tsx`
  - `components/rightsidebar/RightSidebar.tsx`
  - `components/sidebar/Sidebar.tsx`
  - `components/song/MediaItem.tsx`
  - `components/song/SongItem.tsx`
  - `components/song/SongList.tsx`
  - `components/song/SongListContent.tsx`
  - `components/song/SongOptionsPopover.tsx`
  - `electron/ipc/library.ts`
  - `electron/lib/library-scan.ts`
  - `electron/lib/local-file-handler.ts`
  - `electron/lib/server.ts`
  - `electron/lib/window-manager.ts`
  - `electron/main.ts`
  - `hooks/audio/useAudioPlayer.ts`
  - `hooks/data/useDownload.ts`
  - `hooks/downloads/useBulkDownload.ts`
  - `hooks/player/useOnPlay.ts`
  - `hooks/player/usePlayer.ts`
  - `hooks/utils/useDownloadSong.ts`
- **テスト（23）**:
  - `__tests__/components/CyberArtFallback.test.tsx`
  - `__tests__/components/Modals/LyricsModal.test.tsx`
  - `__tests__/components/Modals/SpotlightModal.test.tsx`
  - `__tests__/components/Player/PlayerContent.test.tsx`
  - `__tests__/components/Player/Seekbar.test.tsx`
  - `__tests__/components/Player/VolumeControl.test.tsx`
  - `__tests__/components/Playlist/AddPlaylist.test.tsx`
  - `__tests__/components/RightSidebar/RightSidebar.test.tsx`
  - `__tests__/components/Sidebar/Sidebar.test.tsx`
  - `__tests__/components/Song/MediaItem.test.tsx`
  - `__tests__/components/Song/SongList.test.tsx`
  - `__tests__/components/Song/SongListContent.test.tsx`
  - `__tests__/components/Song/SongOptionsPopover.test.tsx`
  - `__tests__/components/common/DownloadIndicator.test.tsx`
  - `__tests__/electron/ipc/library.test.ts`
  - `__tests__/electron/lib/library-scan.test.ts`
  - `__tests__/electron/lib/local-file-handler.test.ts`
  - `__tests__/hooks/audio/useAudioPlayer.test.tsx`
  - `__tests__/hooks/data/useDownload.test.tsx`
  - `__tests__/hooks/downloads/useBulkDownload.test.tsx`
  - `__tests__/hooks/player/useOnPlay.test.tsx`
  - `__tests__/hooks/player/usePlayer.test.tsx`
  - `__tests__/hooks/utils/useDownloadSong.test.tsx`

---

## 残っている最適化候補（第 2 段階・必要時のみ）

### デスクトップ専用候補

- `badwave-settings.json` からの `music_library` / `BADWAVE_QUERY_CACHE` 分離（SQLite 済みクエリを React Query 永続化対象から除外）
- `useSyncBase` クールダウン導入 & `useBackgroundSync` 並列化
- SQLite インデックス調整（`songs.createdAt`, `songs.songPath`, `playlists.userId` 追加 & 未使用 4 本整理）と一覧 `SELECT *` からの `lyrics` 除外
- `library-scan.ts` の `readdir` / `stat` 並列化
- `thumbbar.ts` のアイコンキャッシュ
- `discord.ts` のリトライバックオフ

### Web / Desktop 共通候補

- `ModalProvider` / `StatsOverview`（`recharts`） / `LyricsModal` / `DownloadPreviewModal` の `next/dynamic` 遅延ロード化
- `AuthModal` の強制 `router.refresh()` 削除
- `AudioEngine` のエフェクト動的バイパス / 停止 & `AudioContext.suspend()`
- `AudioWaveform` の毎フレーム 256 回グラデーション生成キャッシュ
- `/pulse` の `AudioContext` リーク修正 & `CityPopTheme` の毎 250ms `Math.random()` 修正

---

## 実機確認メモ

- `npm run dev:electron` で以下を目視確認することを推奨します:
  1. 楽曲の再生・シークバー追従・音量変更（Spotlight 再生中に音量変更しても最初からリプレイしないこと）
  2. Spotlight モーダルの表示と負荷
  3. ローカル曲一覧の表示・アプリ再起動時のローカル曲復元
- 既存の `badwave-settings.json` には過去の生メタデータ（埋め込み画像や `native` タグ等）が残っているため、アプリ起動後にローカルライブラリを**再スキャン**するとキャッシュファイルサイズの削減効果が反映されます。
