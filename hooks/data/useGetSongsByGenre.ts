import { Song } from "@/types";
import { CACHED_QUERIES, TABLES } from "@/constants";
import { createClient } from "@/libs/supabase/client";
import { useSectionQuery } from "@/libs/query/useSectionQuery";
import { getErrorMessage } from "@/libs/utils/error";
import { normalizeIds } from "@/libs/utils/normalizeIds";
import { buildPostgrestFilter } from "@/libs/utils/postgrest";

/**
 * 指定したジャンルの曲一覧を取得するカスタムフック (オフライン対応)
 *
 * オフライン時はクエリが pause され、PersistQueryClient により
 * キャッシュから即座に表示されます。
 *
 * @param genre ジャンル名またはジャンル名の配列
 */
const useGetSongsByGenre = (genre: string | string[]) => {
  // ジャンルが文字列の場合はカンマで分割し、空白・空文字を取り除く
  const genreArray = (
    typeof genre === "string" ? genre.split(",") : (genre ?? [])
  )
    .map((g) => g.trim())
    .filter(Boolean);

  const {
    data: songs = [],
    isLoading,
    error,
    isPaused,
  } = useSectionQuery<Song[]>({
    queryKey: [CACHED_QUERIES.songsByGenres, genreArray.join(",")],
    enabled: genreArray.length > 0,
    // キャッシュ済みデータにも適用されるため、既存キャッシュの数値IDもここで揃う
    select: normalizeIds,
    webFn: async () => {
      if (genreArray.length === 0) {
        return [];
      }

      const { data, error } = await createClient()
        .from(TABLES.SONGS)
        .select("*")
        .or(
          genreArray
            .map((g) => buildPostgrestFilter("genre", "ilike", `%${g}%`))
            .join(",")
        )
        .order("created_at", { ascending: false });

      if (error) {
        throw new Error(getErrorMessage(error));
      }

      // songs.id は Supabase では数値で返るため文字列に揃える
      return normalizeIds(data);
    },
  });

  return { songs, isLoading, error, isPaused };
};

export default useGetSongsByGenre;