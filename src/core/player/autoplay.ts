/**
 * 单曲相似歌曲无限自动连播（类 Apple Music ∞ Autoplay）
 *
 * 策略：
 * - 双路召回：协同过滤相似曲（simi_song）+ 网易云单曲电台探索（song_simi_get）
 * - 锚定防漂移：以用户最初触发的种子曲为锚点，每 3 轮回拉一次锚点，避免长时连播跑偏
 * - 多样性打散：抑制连续同歌手扎堆，并维护有界会话去重池
 */

import type { Track } from "@shared/types/player";
import { fetchSimilarSongs, fetchToolbarSimilarSongs } from "@/apis/recommend/netease";

/** 队列剩余曲目不超过此阈值时后台续推 */
export const AUTOPLAY_PREFETCH_THRESHOLD = 2;
/** 每次续推追加的相似曲目数 */
const AUTOPLAY_BATCH_SIZE = 3;
/** 会话去重上限（避免无限增长） */
const MAX_SESSION_SEEN = 120;

export interface AutoplayFetchers {
  fetchSimilarSongs: (songId: string) => Promise<Track[]>;
  fetchToolbarSimilarSongs: (songId: string) => Promise<Track[]>;
}

const defaultFetchers: AutoplayFetchers = {
  fetchSimilarSongs,
  fetchToolbarSimilarSongs,
};

let anchorSeed: Track | null = null;
let fetchRound = 0;
let fetchingPromise: Promise<Track[]> | null = null;
const sessionSeen: string[] = [];
const sessionSeenSet = new Set<string>();

/** 归一化主歌手键，用于多样性打散 */
const primaryArtistKey = (track: Track): string => {
  const first = track.artists[0];
  if (!first) return "";
  return (first.id || first.name || "").trim().toLowerCase();
};

/** 写入会话去重池（FIFO 淘汰） */
export const markSeen = (tracks: readonly Track[]): void => {
  for (const track of tracks) {
    if (!track.id || sessionSeenSet.has(track.id)) continue;
    sessionSeen.push(track.id);
    sessionSeenSet.add(track.id);
    if (sessionSeen.length > MAX_SESSION_SEEN) {
      const oldest = sessionSeen.shift();
      if (oldest) sessionSeenSet.delete(oldest);
    }
  }
};

/**
 * 设定锚定种子（用户主动点播新歌或开启连播时调用）
 * @param track - 种子曲目
 */
export const setAnchor = (track: Track | null | undefined): void => {
  if (!track || track.source !== "netease") {
    anchorSeed = null;
    fetchRound = 0;
    return;
  }
  if (anchorSeed?.id !== track.id) {
    anchorSeed = track;
    fetchRound = 0;
  }
  markSeen([track]);
};

/** 重置全部状态（测试与清空队列用） */
export const resetAutoplay = (): void => {
  anchorSeed = null;
  fetchRound = 0;
  fetchingPromise = null;
  sessionSeen.length = 0;
  sessionSeenSet.clear();
};

interface ScoredCandidate {
  track: Track;
  score: number;
  artistKey: string;
}

/**
 * 按相关度 + 探索加权 + 同歌手冷却筛选下一批相似曲目
 */
const selectDiversified = (
  candidates: readonly ScoredCandidate[],
  queueIds: ReadonlySet<string>,
  recentArtists: readonly string[],
  limit: number,
  useSessionSeen: boolean,
): Track[] => {
  const picked: Track[] = [];
  const pickedIds = new Set<string>();
  const rollingArtists = [...recentArtists];
  const pool = candidates.filter(
    (item) =>
      item.track.source === "netease" &&
      !queueIds.has(item.track.id) &&
      (!useSessionSeen || !sessionSeenSet.has(item.track.id)),
  );

  while (picked.length < limit && pool.length > 0) {
    let bestIdx = -1;
    let bestScore = -Infinity;
    const recentWindow = new Set(rollingArtists.slice(-3).filter(Boolean));
    for (let i = 0; i < pool.length; i++) {
      const item = pool[i];
      if (pickedIds.has(item.track.id)) continue;
      const diversityAdjust = item.artistKey && recentWindow.has(item.artistKey) ? -8 : 4;
      const total = item.score + diversityAdjust;
      if (total > bestScore) {
        bestScore = total;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;
    const chosen = pool.splice(bestIdx, 1)[0];
    picked.push(chosen.track);
    pickedIds.add(chosen.track.id);
    if (chosen.artistKey) rollingArtists.push(chosen.artistKey);
  }
  return picked;
};

/** 从队列尾部或锚点中挑选可用于网易云相似召回的种子曲目 */
const resolveTailSeed = (
  queueTracks: readonly Track[],
  currentTrack?: Track | null,
): Track | null => {
  for (let i = queueTracks.length - 1; i >= 0; i--) {
    if (queueTracks[i].source === "netease") return queueTracks[i];
  }
  if (currentTrack?.source === "netease") return currentTrack;
  return anchorSeed;
};

/**
 * 拉取下一批相似推荐曲目（并发自动复用在途请求）
 * @param queueTracks - 当前播放队列全部曲目
 * @param currentTrack - 当前播放曲目
 * @param limit - 期望追加曲目数，默认 3
 * @param fetchers - 可注入拉取函数（测试用）
 */
export const fetchNextSimilarBatch = (
  queueTracks: readonly Track[],
  currentTrack?: Track | null,
  limit = AUTOPLAY_BATCH_SIZE,
  fetchers: AutoplayFetchers = defaultFetchers,
): Promise<Track[]> => {
  if (fetchingPromise) return fetchingPromise;

  const tailSeed = resolveTailSeed(queueTracks, currentTrack);
  if (!tailSeed) return Promise.resolve([]);
  if (!anchorSeed) anchorSeed = tailSeed;

  const queueIds = new Set(queueTracks.map((t) => t.id));
  if (currentTrack?.id) queueIds.add(currentTrack.id);
  const recentArtists = queueTracks.slice(-3).map(primaryArtistKey).filter(Boolean);
  const includeAnchorRecall =
    fetchRound > 0 && fetchRound % 3 === 2 && !!anchorSeed && anchorSeed.id !== tailSeed.id;

  fetchingPromise = (async () => {
    try {
      const tasks: Array<Promise<{ source: "simi" | "toolbar" | "anchor"; tracks: Track[] }>> = [
        fetchers
          .fetchSimilarSongs(tailSeed.id)
          .then((tracks) => ({ source: "simi" as const, tracks })),
        fetchers
          .fetchToolbarSimilarSongs(tailSeed.id)
          .then((tracks) => ({ source: "toolbar" as const, tracks })),
      ];
      if (includeAnchorRecall && anchorSeed) {
        tasks.push(
          fetchers
            .fetchSimilarSongs(anchorSeed.id)
            .then((tracks) => ({ source: "anchor" as const, tracks })),
        );
      }

      const settled = await Promise.allSettled(tasks);
      const dedupById = new Map<string, ScoredCandidate>();
      const pushCandidate = (track: Track, score: number): void => {
        if (!track.id) return;
        const existing = dedupById.get(track.id);
        if (!existing || score > existing.score) {
          dedupById.set(track.id, { track, score, artistKey: primaryArtistKey(track) });
        }
      };

      for (const res of settled) {
        if (res.status !== "fulfilled") continue;
        const { source, tracks } = res.value;
        tracks.forEach((track, idx) => {
          const base =
            source === "toolbar"
              ? 6.5 - idx * 0.3
              : source === "anchor"
                ? 5.2 - idx * 0.35
                : 5.0 - idx * 0.4;
          pushCandidate(track, base);
        });
      }

      // 若尾曲召回不足且尚未查过锚点，补充一次锚点双路兜底
      if (dedupById.size === 0 && anchorSeed && anchorSeed.id !== tailSeed.id) {
        const fallback = await Promise.allSettled([
          fetchers.fetchSimilarSongs(anchorSeed.id),
          fetchers.fetchToolbarSimilarSongs(anchorSeed.id),
        ]);
        for (const res of fallback) {
          if (res.status !== "fulfilled") continue;
          res.value.forEach((track, idx) => pushCandidate(track, 4.5 - idx * 0.3));
        }
      }

      const allCandidates = [...dedupById.values()];
      let picked = selectDiversified(allCandidates, queueIds, recentArtists, limit, true);
      // 仅当严格去重池全部耗尽时，放宽历史去重但仍保留当前队列去重
      if (picked.length === 0 && allCandidates.length > 0) {
        picked = selectDiversified(allCandidates, queueIds, recentArtists, limit, false);
      }
      if (picked.length > 0) {
        markSeen(picked);
        fetchRound += 1;
      }
      return picked;
    } catch (error) {
      console.warn("[autoplay] 相似歌曲续推失败:", error);
      return [];
    } finally {
      fetchingPromise = null;
    }
  })();

  return fetchingPromise;
};
