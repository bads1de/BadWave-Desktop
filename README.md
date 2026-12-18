<div align="center">

# BadWave Desktop

**Web の柔軟性とデスクトップのパワーを融合させた、Windows 向けの高性能音楽プレイヤー**

<p align="center">
  <a href="https://www.electronjs.org/">
    <img src="https://img.shields.io/badge/Electron-47848F?style=for-the-badge&logo=electron&logoColor=white" alt="Electron">
  </a>
  <a href="https://nextjs.org/">
    <img src="https://img.shields.io/badge/Next.js-black?style=for-the-badge&logo=next.js&logoColor=white" alt="Next.js">
  </a>
  <a href="https://www.typescriptlang.org/">
    <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript">
  </a>
  <a href="https://www.python.org/">
    <img src="https://img.shields.io/badge/Python-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python">
  </a>
  <a href="https://tailwindcss.com/">
    <img src="https://img.shields.io/badge/Tailwind_CSS-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white" alt="Tailwind CSS">
  </a>
</p>

<br>

<img src="public/20edb87187fc6d4688bfc8fc5c826eea.jpg" width="100%" alt="BadWave Desktop Screenshot" style="border-radius: 10px;">

<br>
<br>

**Electron** と **Next.js (Renderer)** を組み合わせたハイブリッド構成を採用。<br>
ローカルファーストなデータベース設計と、**Python** と連携した高度な解析機能（歌詞生成など）を搭載しています。

</div>

---

### 1. Electron + Next.js ハイブリッド & IPC 設計

レンダラープロセスに Next.js を採用することで、Web 版と同様のモダンな開発体験を維持しつつ、Electron のメインプロセスと厳密に分離された **IPC (Inter-Process Communication)** ブリッジを通じてネイティブ機能にアクセスします。

- **Context Isolation**: `preload/index.ts` で `contextBridge` を使用し、許可されたチャンネル (`electron.offline`, `electron.discord` 等) のみを Web 側に公開するセキュアな設計です。
- **型安全な通信**: IPC ハンドラーと呼び出し側のインターフェースを厳格に管理しています。

### 2. Python 統合による AI 機能

アプリ内に Python ランタイムを同梱し、Node.js だけでは難しい高度なメディア処理を実現しています。

- **歌詞生成 (LRC Generator)**: `python/lrc_generator.py` を IPC 経由で呼び出し、楽曲のボーカルを解析して同期歌詞ファイル (.lrc) を自動生成します。
- **ボーカル分離**: `python/vocal_separator.py` による Stem 分離機能（実験的機能）。
- **ビジュアライザー動画生成**: `python/music_visualizer.py` を IPC 経由で呼び出し、カバー画像と楽曲音声から 552×552 のオーディオリアクティブ MP4 動画を生成します（DirectML GPU 加速・CPU フォールバック対応）。

### 3. デスクトップネイティブ体験

- **Discord RPC**: 再生中の楽曲情報を Discord のステータスにリアルタイム反映します。
- **グローバルショートカット**: アプリがバックグラウンドにあってもキーボードで再生制御が可能。
- **ローカルライブラリ管理**: `better-sqlite3` を使用し、ローカルファイルシステム上の楽曲とメタデータを高速に管理。オフラインでも即座に検索・再生が可能です。

## 🛠 技術スタック

| Category          | Technology                     | Usage                              |
| :---------------- | :----------------------------- | :--------------------------------- |
| **Shell**         | **Electron**                   | デスクトップアプリ基盤             |
| **Renderer**      | **Next.js 15**                 | UI レンダリング、ルーティング      |
| **Database**      | **better-sqlite3**             | 高速な同期型 SQLite ドライバー     |
| **ORM**           | **Drizzle ORM**                | 型安全なスキーマ定義、クエリビルダ |
| **AI/Analysis**   | **Python**                     | 歌詞生成、音声解析バックエンド     |
| **Communication** | **IPC**                        | メイン/レンダラー間通信            |
| **State**         | **Zustand**                    | クライアント状態管理               |
| **Styling**       | **Tailwind CSS**, **Radix UI** | UI コンポーネント                  |
| **Build**         | **electron-builder**           | インストーラー作成、Python同梱処理 |

## 📂 ディレクトリ構造の解説

```bash
badwave-desktop/
├── app/                # Next.js App Router (レンダラープロセス)
├── electron/           # Electron メインプロセス
│   ├── ipc/            # IPC ハンドラー (API実装)
│   │   ├── offline.ts  # ダウンロード管理
│   │   ├── discord.ts  # Discord RPC
│   │   ├── transcribe.ts # Python連携
│   │   └── visualizer.ts # ビジュアライザー動画生成
│   ├── db/             # ローカルSQLite設定・スキーマ
│   └── preload/        # Preloadスクリプト (Context Bridge)
├── python/             # Python スクリプト (AI/解析)
└── hooks/              # React Hooks (IPC呼び出しラッパー)
```

## 🚀 開発の始め方

### 前提条件

- Node.js (LTS v18+ 推奨)
- Python (ビルド時に必要)
- Windows Build Tools (ネイティブモジュール用)

### インストール手順

1. **リポジトリのクローン:**

   ```bash
   git clone https://github.com/bads1de/BadWave-Desktop.git
   cd BadWave-Desktop
   ```

2. **依存関係のインストール:**

   ```bash
   npm install
   ```

3. **ネイティブモジュールのリビルド:**
   Electron の V8 バージョンに合わせてネイティブモジュール (`better-sqlite3` 等) を再コンパイルします。

   ```bash
   npm run rebuild:electron
   ```

4. **環境変数の設定:**
   `.env.local` に Supabase 等の情報を設定してください。

### 開発・ビルド

- **開発モード起動:**
  Next.js サーバーと Electron を同時に立ち上げます。

  ```bash
  npm run dev:electron
  ```

- **インストーラー作成 (Production Build):**
  Next.js のエクスポート、Electron のコンパイル、Python 環境のバンドルを行い、インストーラー (.exe 等) を生成します。

  ```bash
  npm run dist:electron
  ```

## 🔌 IPC インターフェース

セキュリティのため、レンダラープロセスからは `window.electron` オブジェクトを通じてのみメインプロセス機能へアクセス可能です。

```typescript
// 例: オフライン楽曲の取得
const offlineSongs = await window.electron.offline.getSongs();

// 例: 歌詞生成 (Python連携)
await window.electron.transcribe.generateLrc(audioPath, text);

// 例: ビジュアライザー動画生成の準備
const prep = await window.electron.visualizer.prepare(songId);
```
