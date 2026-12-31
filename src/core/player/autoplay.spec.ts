import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@shared/types/player";
import { fetchNextSimilarBatch, resetAutoplay, setAnchor, type AutoplayFetchers } from "./autoplay";

const makeTrack = (
  id: string,
  artistId: string,
  artistName: string,
  source: Track["source"] = "netease",
): Track => ({
  id,
  source,
  title: `Track ${id}`,
  artists: [{ id: artistId, name: artistName }],
  duration: 210_000,
});

beforeEach(() => {
  resetAutoplay();
});

describe("单曲相似歌曲自动连播引擎", () => {
  it("双路召回并打散同歌手扎堆，同时排除当前队列已有曲目", async () => {
    const seed = makeTrack("1", "a1", "花譜");
    setAnchor(seed);

    const fetchers: AutoplayFetchers = {
      fetchSimilarSongs: vi.fn().mockResolvedValue([
        makeTrack("1", "a1", "花譜"), // 已在队列
        makeTrack("2", "a1", "花譜"), // 同歌手
        makeTrack("3", "a1", "花譜"), // 同歌手
        makeTrack("4", "a2", "鹿乃"),
        makeTrack("5", "a3", "理芽"),
      ]),
      fetchToolbarSimilarSongs: vi.fn().mockResolvedValue([makeTrack("6", "a4", "すりぃ")]),
    };

    const batch = await fetchNextSimilarBatch([seed], seed, 3, fetchers);
    expect(batch).toHaveLength(3);
    expect(batch.map((t) => t.id)).not.toContain("1");
    // 探索曲 + 非同歌手优先排在前面，不会连续出同歌手花譜
    expect(batch[0].id).toBe("6");
    expect(batch.map((t) => t.artists[0].name)).toEqual(["すりぃ", "鹿乃", "理芽"]);
  });

  it("跨轮次自动去重，并在第 3 轮回拉原始锚定种子防止跑偏", async () => {
    const anchor = makeTrack("10", "a1", "YOASOBI");
    const t1 = makeTrack("11", "a2", "ヨルシカ");
    const t2 = makeTrack("12", "a3", "DECO*27");
    setAnchor(anchor);

    const fetchSimilarSongs = vi
      .fn()
      .mockResolvedValueOnce([t1])
      .mockResolvedValueOnce([t2])
      .mockResolvedValueOnce([makeTrack("13", "a4", "あたらよ")])
      .mockResolvedValueOnce([makeTrack("14", "a5", "米津玄師")]);
    const fetchToolbarSimilarSongs = vi.fn().mockResolvedValue([]);
    const fetchers: AutoplayFetchers = { fetchSimilarSongs, fetchToolbarSimilarSongs };

    const r1 = await fetchNextSimilarBatch([anchor], anchor, 1, fetchers);
    expect(r1.map((t) => t.id)).toEqual(["11"]);

    const r2 = await fetchNextSimilarBatch([anchor, t1], t1, 1, fetchers);
    expect(r2.map((t) => t.id)).toEqual(["12"]);

    // 第 3 轮（fetchRound === 2）除了尾曲 t2 外，应额外回拉锚点 anchor 防止漂移
    const r3 = await fetchNextSimilarBatch([anchor, t1, t2], t2, 2, fetchers);
    expect(fetchSimilarSongs).toHaveBeenCalledWith("12");
    expect(fetchSimilarSongs).toHaveBeenCalledWith("10");
    expect(r3.map((t) => t.id)).toEqual(["14", "13"]);
  });

  it("冷门曲 simi_song 为空时自动依靠 song_simi_get 续推，非网易云队列直接返回空", async () => {
    const localOnly = makeTrack("local:1", "l1", "Local", "local");
    expect(await fetchNextSimilarBatch([localOnly], localOnly, 3)).toEqual([]);

    const niche = makeTrack("99", "a9", "Niche");
    setAnchor(niche);
    const fetchers: AutoplayFetchers = {
      fetchSimilarSongs: vi.fn().mockResolvedValue([]),
      fetchToolbarSimilarSongs: vi.fn().mockResolvedValue([makeTrack("100", "a10", "Fresh")]),
    };
    const batch = await fetchNextSimilarBatch([niche], niche, 3, fetchers);
    expect(batch.map((t) => t.id)).toEqual(["100"]);
  });
});
