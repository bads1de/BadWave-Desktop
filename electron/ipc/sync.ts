import { CHANNELS } from "../channels";
import { ipcMain } from "electron";
import { getDb } from "../db/client";
import {
  songs,
  playlists,
  playlistSongs,
  likedSongs,
  sectionCache,
  spotlights,
} from "../db/schema";
import { normalizeId } from "../utils";
import {
  mapSyncPlaylistToRow,
  mapSyncSongToRow,
  mapSyncSpotlightToRow,
  SongDownloadedFields,
  SpotlightDownloadedFields,
} from "../utils/syncMapper";
import { eq, inArray, sql } from "drizzle-orm";
import { getErrorMessage } from "../lib/error";
import {
  validateInput,
  songsForSyncSchema,
  playlistsForSyncSchema,
  playlistSongsSyncSchema,
  likedSongsSyncSchema,
  spotlightsForSyncSchema,
  sectionSyncSchema,
} from "../lib/ipc-validate";
import type {
  PlaylistForSync,
  SongForSync,
  SpotlightForSync,
} from "../../types";

// SQLiteのバインド変数上限 (SQLITE_MAX_VARIABLE_NUMBER) を考慮したバッチサイズ
// songs: 17カラム → 999 / 17 ≈ 58曲/batch
const BATCH_SIZE = 50;

export function setupSyncHandlers() {
  const db = getDb();

  /**
   * 楽曲メタデータをバルクupsertする
   *
   * 既存レコードを1クエリでプリフェッチし、downloaded fields (songPath, imagePath, videoPath, downloadedAt)
   * を保持したままバルクINSERTする。SQLite変数制限(999)を超えないようバッチ分割する。
   */
  function internalSyncSongs(songsData: SongForSync[]) {
    if (songsData.length === 0) return 0;

    const ids = songsData.map((song) => normalizeId(song.id));

    // 1. 既存レコードのdownloaded fieldsをバッチでプリフェッチ
    const existingMap = new Map<string, SongDownloadedFields>();

    for (let i = 0; i < ids.length; i += BATCH_SIZE) {
      const batchIds = ids.slice(i, i + BATCH_SIZE);
      const rows = db
        .select({
          id: songs.id,
          songPath: songs.songPath,
          imagePath: songs.imagePath,
          videoPath: songs.videoPath,
          downloadedAt: songs.downloadedAt,
          duration: songs.duration,
          playCount: songs.playCount,
          likeCount: songs.likeCount,
          createdAt: songs.createdAt,
        })
        .from(songs)
        .where(inArray(songs.id, batchIds))
        .all();

      for (const row of rows) {
        existingMap.set(row.id, row);
      }
    }

    // 2. 全レコードを構築（downloaded fieldsは既存値を保持）
    const records = songsData.map((song) =>
      mapSyncSongToRow(song, existingMap.get(normalizeId(song.id)))
    );

    // 3. バルクUPSERT（バッチ分割して変数制限を回避）
    for (let i = 0; i < records.length; i += BATCH_SIZE) {
      const batch = records.slice(i, i + BATCH_SIZE);
      db.insert(songs)
        .values(batch)
        .onConflictDoUpdate({
          target: songs.id,
          set: {
            title: sql`excluded.title`,
            author: sql`excluded.author`,
            originalSongPath: sql`excluded.original_song_path`,
            originalImagePath: sql`excluded.original_image_path`,
            originalVideoPath: sql`excluded.original_video_path`,
            duration: sql`excluded.duration`,
            genre: sql`excluded.genre`,
            lyrics: sql`excluded.lyrics`,
            playCount: sql`excluded.play_count`,
            likeCount: sql`excluded.like_count`,
            createdAt: sql`excluded.created_at`,
          },
        })
        .run();
    }

    return songsData.length;
  }

  ipcMain.handle(CHANNELS.SYNC_SONGS_METADATA, async (_, rawData: unknown) => {
    try {
      const data = validateInput(
        songsForSyncSchema,
        rawData,
        CHANNELS.SYNC_SONGS_METADATA,
      ) as SongForSync[];
      const count = db.transaction(() => internalSyncSongs(data));
      return { success: true, count };
    } catch (error: unknown) {
      console.error("[Sync] Songs Metadata Error:", error);
      return { success: false, error: getErrorMessage(error) };
    }
  });

  ipcMain.handle(CHANNELS.SYNC_PLAYLISTS, async (_, rawData: unknown) => {
    try {
      const data = validateInput(
        playlistsForSyncSchema,
        rawData,
        CHANNELS.SYNC_PLAYLISTS,
      ) as PlaylistForSync[];

      if (data.length === 0) return { success: true, count: 0 };

      const records = data.map(mapSyncPlaylistToRow);

      // SQLiteのバインド変数上限(999)を超えないようバッチ分割してトランザクション内UPSERT
      db.transaction(() => {
        for (let i = 0; i < records.length; i += BATCH_SIZE) {
          const batch = records.slice(i, i + BATCH_SIZE);
          db.insert(playlists)
            .values(batch)
            .onConflictDoUpdate({
              target: playlists.id,
              set: {
                title: sql`excluded.title`,
                imagePath: sql`excluded.image_path`,
                isPublic: sql`excluded.is_public`,
              },
            })
            .run();
        }
      });

      return { success: true, count: data.length };
    } catch (error: unknown) {
      console.error("[Sync] Playlists Error:", error);
      return { success: false, error: getErrorMessage(error) };
    }
  });

  ipcMain.handle(
    CHANNELS.SYNC_PLAYLIST_SONGS,
    async (_, rawInput: unknown) => {
      try {
        const { playlistId, songs: fullSongsData } = validateInput(
          playlistSongsSyncSchema,
          rawInput,
          CHANNELS.SYNC_PLAYLIST_SONGS,
        ) as { playlistId: string; songs: SongForSync[] };

        const normalizedPlaylistId = normalizeId(playlistId);

        db.transaction(() => {
          // 対象プレイリストの既存リンクをクリアしてから最新リストを挿入（削除の差分同期）
          db.delete(playlistSongs)
            .where(eq(playlistSongs.playlistId, normalizedPlaylistId))
            .run();

          if (fullSongsData.length === 0) return;

          internalSyncSongs(fullSongsData);

          const joinRecords = fullSongsData.map((songData) => ({
            id: `${normalizedPlaylistId}_${normalizeId(songData.id)}`,
            playlistId: normalizedPlaylistId,
            songId: normalizeId(songData.id),
            addedAt: songData.created_at,
          }));

          for (let i = 0; i < joinRecords.length; i += BATCH_SIZE) {
            const batch = joinRecords.slice(i, i + BATCH_SIZE);
            db.insert(playlistSongs)
              .values(batch)
              .onConflictDoNothing()
              .run();
          }
        });

        return { success: true, count: fullSongsData.length };
      } catch (error: unknown) {
        console.error("[Sync] Playlist Songs Error:", error);
        return { success: false, error: getErrorMessage(error) };
      }
    }
  );

  ipcMain.handle(
    CHANNELS.SYNC_LIKED_SONGS,
    async (_, rawInput: unknown) => {
      try {
        const { userId, songs: fullSongsData } = validateInput(
          likedSongsSyncSchema,
          rawInput,
          CHANNELS.SYNC_LIKED_SONGS,
        ) as { userId: string; songs: SongForSync[] };

        const normalizedUserId = String(userId);

        db.transaction(() => {
          // 対象ユーザーの既存いいねをクリアしてから最新リストを挿入（解除の差分同期）
          db.delete(likedSongs)
            .where(eq(likedSongs.userId, normalizedUserId))
            .run();

          if (fullSongsData.length === 0) return;

          internalSyncSongs(fullSongsData);

          const joinRecords = fullSongsData.map((songData) => ({
            userId: normalizedUserId,
            songId: normalizeId(songData.id),
            likedAt: songData.created_at || new Date().toISOString(),
          }));

          for (let i = 0; i < joinRecords.length; i += BATCH_SIZE) {
            const batch = joinRecords.slice(i, i + BATCH_SIZE);
            db.insert(likedSongs)
              .values(batch)
              .onConflictDoNothing()
              .run();
          }
        });

        return { success: true, count: fullSongsData.length };
      } catch (error: unknown) {
        console.error("[Sync] Liked Songs Error:", error);
        return { success: false, error: getErrorMessage(error) };
      }
    }
  );

  ipcMain.handle(CHANNELS.SYNC_SPOTLIGHTS_METADATA, async (_, rawData: unknown) => {
    try {
      const data = validateInput(
        spotlightsForSyncSchema,
        rawData,
        CHANNELS.SYNC_SPOTLIGHTS_METADATA,
      ) as SpotlightForSync[];

      if (data.length === 0) return { success: true, count: 0 };

      // 既存レコードのdownloaded fieldsをバッチでプリフェッチ
      const ids = data.map((item) => normalizeId(item.id));
      const existingMap = new Map<string, SpotlightDownloadedFields>();

      for (let i = 0; i < ids.length; i += BATCH_SIZE) {
        const batchIds = ids.slice(i, i + BATCH_SIZE);
        const rows = db
          .select({
            id: spotlights.id,
            videoPath: spotlights.videoPath,
            thumbnailPath: spotlights.thumbnailPath,
            downloadedAt: spotlights.downloadedAt,
          })
          .from(spotlights)
          .where(inArray(spotlights.id, batchIds))
          .all();

        for (const row of rows) {
          existingMap.set(row.id, row);
        }
      }

      const records = data.map((item) =>
        mapSyncSpotlightToRow(item, existingMap.get(normalizeId(item.id)))
      );

      // バッチ分割してトランザクション内UPSERT
      db.transaction(() => {
        for (let i = 0; i < records.length; i += BATCH_SIZE) {
          const batch = records.slice(i, i + BATCH_SIZE);
          db.insert(spotlights)
            .values(batch)
            .onConflictDoUpdate({
              target: spotlights.id,
              set: {
                title: sql`excluded.title`,
                author: sql`excluded.author`,
                description: sql`excluded.description`,
                genre: sql`excluded.genre`,
                originalVideoPath: sql`excluded.original_video_path`,
                originalThumbnailPath: sql`excluded.original_thumbnail_path`,
                createdAt: sql`excluded.created_at`,
              },
            })
            .run();
        }
      });

      return { success: true, count: data.length };
    } catch (error: unknown) {
      console.error("[Sync] Spotlights Metadata Error:", error);
      return { success: false, error: getErrorMessage(error) };
    }
  });

  ipcMain.handle(
    CHANNELS.SYNC_SECTION,
    async (_, rawInput: unknown) => {
      try {
        const { key, data } = validateInput(
          sectionSyncSchema,
          rawInput,
          CHANNELS.SYNC_SECTION,
        );
        const itemIds = data.map((item) => normalizeId(item.id));

        await db
          .insert(sectionCache)
          .values({
            key,
            itemIds,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: sectionCache.key,
            set: {
              itemIds,
              updatedAt: new Date(),
            },
          });

        return { success: true, count: itemIds.length };
      } catch (error: unknown) {
        console.error(`[Sync] Section Error:`, error);
        return { success: false, error: getErrorMessage(error) };
      }
    }
  );
}
