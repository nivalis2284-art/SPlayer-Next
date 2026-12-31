import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import { callNetease } from "@main/apis/netease";

const jsonContent = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

export type NeteaseCaller = (
  name: string,
  params?: Record<string, unknown>,
) => Promise<{ status: number; body: any }>;

const TRACK_CHUNK_SIZE = 20;
const SONG_DETAIL_BATCH = 200;
const WIKI_CONCURRENCY = 3;

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const normalizeId = (value: string | number): string => String(value).trim();

const assertOk = (res: { status: number; body: any }, action: string): any => {
  const body = res.body;
  const code = Number(body?.code ?? res.status);
  if (code !== 200) {
    const msg = body?.message || body?.msg || `HTTP ${res.status} / code ${code}`;
    throw new Error(`${action}失败: ${msg}`);
  }
  return body;
};

const requireNeteaseUser = async (
  call: NeteaseCaller,
): Promise<{ userId: string; nickname: string }> => {
  const body = assertOk(await call("user_account"), "获取网易云登录状态");
  const uid = body?.profile?.userId ?? body?.account?.id;
  if (!uid || body?.account?.anonimousUser) {
    throw new Error("网易云音乐尚未登录，请先在 SPlayer-Next 内完成登录后再操作歌单");
  }
  return {
    userId: String(uid),
    nickname: String(body?.profile?.nickname ?? ""),
  };
};

interface CompactSong {
  id: string;
  name: string;
  artists: string[];
  album: string;
  durationMs: number;
  year?: number;
  alias?: string;
}

const toCompactSong = (song: any): CompactSong => {
  const ar = Array.isArray(song?.ar) ? song.ar : Array.isArray(song?.artists) ? song.artists : [];
  const al = song?.al ?? song?.album;
  const aliasList = Array.isArray(song?.alia)
    ? song.alia
    : Array.isArray(song?.alias)
      ? song.alias
      : [];
  const publishTime = Number(song?.publishTime ?? al?.publishTime ?? 0);
  const year =
    publishTime > 0 && Number.isFinite(publishTime)
      ? new Date(publishTime).getFullYear()
      : undefined;
  return {
    id: String(song?.id ?? ""),
    name: String(song?.name ?? ""),
    artists: ar.map((a: any) => String(a?.name ?? "").trim()).filter(Boolean),
    album: String(al?.name ?? ""),
    durationMs: Number(song?.dt ?? song?.duration ?? 0),
    ...(year && year >= 1800 && year <= 9999 ? { year } : {}),
    ...(aliasList[0] ? { alias: String(aliasList[0]) } : {}),
  };
};

export interface ParsedSongWiki {
  id: string;
  genres: string[];
  tags: string[];
  language?: string;
  bpm?: string;
  releaseDate?: string;
  version?: string;
  credits: {
    lyricist: string[];
    composer: string[];
    arranger: string[];
  };
  relatedPlaylists: string[];
  similarSongs: Array<{ id: string; name: string; artists: string[] }>;
}

/**
 * 从网易云 song_wiki_info 原始响应中提取用于 AI 分类的紧凑结构（剔除冗长歌词正文）
 */
export const parseSongWikiInfo = (songId: string, body: any): ParsedSongWiki => {
  const result: ParsedSongWiki = {
    id: songId,
    genres: [],
    tags: [],
    credits: { lyricist: [], composer: [], arranger: [] },
    relatedPlaylists: [],
    similarSongs: [],
  };

  const blocks: any[] = Array.isArray(body?.data?.blocks) ? body.data.blocks : [];

  const wikiBlock = blocks.find((b) => b?.positionCode === "songDetailNewSongWiki");
  const subBlocks: any[] = Array.isArray(wikiBlock?.rnData?.blocks) ? wikiBlock.rnData.blocks : [];
  for (const sub of subBlocks) {
    const elements: any[] = Array.isArray(sub?.blockInfo?.wikiSubElementVos)
      ? sub.blockInfo.wikiSubElementVos
      : [];
    for (const el of elements) {
      const title = String(el?.title ?? "").trim();
      const metas: string[] = Array.isArray(el?.wikiSubMetaVos)
        ? el.wikiSubMetaVos.map((m: any) => String(m?.text ?? "").trim()).filter(Boolean)
        : [];
      const content = typeof el?.content === "string" ? el.content.trim() : "";

      if (title === "曲风") result.genres.push(...metas);
      else if (title === "推荐标签") result.tags.push(...metas);
      else if (title === "语种" && content) result.language = content;
      else if (title === "BPM" && content) result.bpm = content;
      else if (title === "发行时间" && content) result.releaseDate = content;
      else if (title === "发行版本" && content) result.version = content;
      else if (title === "作词") result.credits.lyricist.push(...metas);
      else if (title === "作曲") result.credits.composer.push(...metas);
      else if (title === "编曲") result.credits.arranger.push(...metas);
    }
  }

  const simPlBlock = blocks.find((b) => b?.positionCode === "songWikiSimPlaylist");
  if (Array.isArray(simPlBlock?.rnData?.simPlaylist)) {
    result.relatedPlaylists = simPlBlock.rnData.simPlaylist
      .slice(0, 6)
      .map((p: any) => String(p?.name ?? "").trim())
      .filter(Boolean);
  }

  const simSongsBlock = blocks.find((b) => b?.positionCode === "songWikiSimSongs");
  if (Array.isArray(simSongsBlock?.rnData?.simSongs)) {
    result.similarSongs = simSongsBlock.rnData.simSongs.slice(0, 6).map((s: any) => ({
      id: String(s?.id ?? ""),
      name: String(s?.name ?? ""),
      artists: Array.isArray(s?.artists)
        ? s.artists.map((a: any) => String(a?.name ?? "").trim()).filter(Boolean)
        : [],
    }));
  }

  return result;
};

const fetchPlaylistTrackIds = async (
  call: NeteaseCaller,
  playlistId: string,
): Promise<string[]> => {
  const body = assertOk(
    await call("playlist_detail", { id: playlistId }),
    `读取歌单 ${playlistId}`,
  );
  const pl = body?.playlist;
  if (Array.isArray(pl?.trackIds) && pl.trackIds.length > 0) {
    return pl.trackIds.map((item: any) => String(item?.id ?? "")).filter(Boolean);
  }
  if (Array.isArray(pl?.tracks)) {
    return pl.tracks.map((t: any) => String(t?.id ?? "")).filter(Boolean);
  }
  return [];
};

const hydrateSongs = async (
  call: NeteaseCaller,
  ids: readonly string[],
  knownById: Map<string, CompactSong>,
): Promise<CompactSong[]> => {
  const missing = ids.filter((id) => !knownById.has(id));
  for (let i = 0; i < missing.length; i += SONG_DETAIL_BATCH) {
    const chunk = missing.slice(i, i + SONG_DETAIL_BATCH);
    const body = assertOk(await call("song_detail", { ids: chunk.join(",") }), "批量补全歌曲详情");
    for (const raw of body?.songs ?? []) {
      const compact = toCompactSong(raw);
      if (compact.id) knownById.set(compact.id, compact);
    }
  }
  return ids.map((id) => knownById.get(id)).filter((s): s is CompactSong => Boolean(s));
};

/**
 * 向 SPlayer MCP 服务器注册网易云歌单整理工具（独立模块，低上游冲突）
 * @param server - MCP Server 实例
 * @param call - 网易云接口调用器，默认复用宿主登录态 callNetease
 */
export const registerNeteasePlaylistTools = (
  server: McpServer,
  call: NeteaseCaller = callNetease,
): void => {
  server.registerTool(
    "netease_list_playlists",
    {
      title: "列出网易云歌单",
      description:
        "列出当前登录网易云账号的歌单（包含「我喜欢的音乐」和全部自建/收藏歌单），返回歌单 ID、名称、曲目数、简介与标签。整理歌单前应先调用此工具获取目标歌单清单。",
      inputSchema: {
        scope: z
          .enum(["created", "subscribed", "all"])
          .default("created")
          .describe(
            "筛选范围：created=仅我创建的（含红心歌单，默认），subscribed=收藏的，all=全部",
          ),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ scope }) => {
      const { userId, nickname } = await requireNeteaseUser(call);
      const all: any[] = [];
      let offset = 0;
      const limit = 100;
      // 最多翻 10 页（1000 个歌单）防止异常死循环
      for (let page = 0; page < 10; page++) {
        const body = assertOk(
          await call("user_playlist", { uid: userId, limit, offset }),
          "获取用户歌单列表",
        );
        const batch: any[] = Array.isArray(body?.playlist) ? body.playlist : [];
        all.push(...batch);
        if (!body?.more || batch.length < limit) break;
        offset += batch.length;
      }

      const likedPlaylist = all.find(
        (pl) => String(pl?.creator?.userId ?? "") === userId && Number(pl?.specialType) === 5,
      );
      const mapped = all
        .map((pl) => {
          const isOwned = String(pl?.creator?.userId ?? "") === userId;
          return {
            id: String(pl?.id ?? ""),
            name: String(pl?.name ?? ""),
            trackCount: Number(pl?.trackCount ?? 0),
            isOwned,
            isLikedPlaylist: isOwned && Number(pl?.specialType) === 5,
            privacy: Number(pl?.privacy ?? 0) === 10,
            description: pl?.description ? String(pl.description) : undefined,
            tags: Array.isArray(pl?.tags) ? pl.tags.map(String) : [],
          };
        })
        .filter((pl) => {
          if (scope === "created") return pl.isOwned;
          if (scope === "subscribed") return !pl.isOwned;
          return true;
        });

      return jsonContent({
        userId,
        nickname,
        likedPlaylistId: likedPlaylist ? String(likedPlaylist.id) : null,
        total: mapped.length,
        playlists: mapped,
      });
    },
  );

  server.registerTool(
    "netease_get_playlist_tracks",
    {
      title: "读取网易云歌单曲目（支持排除已归类歌单）",
      description:
        "读取指定网易云歌单的曲目列表。支持传入 excludePlaylistIds 自动剔除已存在于其他自建歌单中的歌曲，非常适合直接筛选「我喜欢的音乐」里尚未归类的新歌。",
      inputSchema: {
        playlistId: z.string().trim().min(1).describe("目标歌单 ID"),
        offset: z.number().int().min(0).default(0).describe("分页偏移，默认 0"),
        limit: z.number().int().min(1).max(200).default(50).describe("每页数量，默认 50，最大 200"),
        excludePlaylistIds: z
          .array(z.string().trim().min(1))
          .max(50)
          .optional()
          .describe("可选：排除这些歌单中已包含的歌曲 ID（用于只筛出未归类歌曲）"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ playlistId, offset, limit, excludePlaylistIds }) => {
      const pid = normalizeId(playlistId);
      const body = assertOk(await call("playlist_detail", { id: pid }), "读取歌单详情");
      const pl = body?.playlist;
      if (!pl) throw new Error(`歌单 ${pid} 不存在或无权访问`);

      const knownById = new Map<string, CompactSong>();
      for (const raw of pl.tracks ?? []) {
        const compact = toCompactSong(raw);
        if (compact.id) knownById.set(compact.id, compact);
      }

      const fullIds: string[] =
        Array.isArray(pl.trackIds) && pl.trackIds.length > 0
          ? pl.trackIds.map((item: any) => String(item?.id ?? "")).filter(Boolean)
          : [...knownById.keys()];

      let filteredIds = fullIds;
      const excludedIds = new Set<string>();
      if (excludePlaylistIds && excludePlaylistIds.length > 0) {
        const uniqueExcludes = [...new Set(excludePlaylistIds.map(normalizeId))].filter(
          (id) => id !== pid,
        );
        const results = await Promise.all(
          uniqueExcludes.map((exPid) => fetchPlaylistTrackIds(call, exPid)),
        );
        for (const list of results) {
          for (const tid of list) excludedIds.add(tid);
        }
        filteredIds = fullIds.filter((tid) => !excludedIds.has(tid));
      }

      const pageIds = filteredIds.slice(offset, offset + limit);
      const tracks = await hydrateSongs(call, pageIds, knownById);

      return jsonContent({
        playlistId: pid,
        name: String(pl.name ?? ""),
        totalTracks: fullIds.length,
        filteredTotal: filteredIds.length,
        excludedTrackCount: fullIds.length - filteredIds.length,
        offset,
        limit,
        hasMore: offset + pageIds.length < filteredIds.length,
        tracks,
      });
    },
  );

  server.registerTool(
    "netease_get_songs_wiki",
    {
      title: "批量查询网易云歌曲百科标签",
      description:
        "批量查询歌曲的网易云官方百科信息（曲风、推荐标签、语种、BPM、发行时间、作词/作曲/编曲、相似歌曲与高频收录歌单名），用于对冷门歌曲进行精准分类。单次最多 15 首。",
      inputSchema: {
        songIds: z.array(z.string().trim().min(1)).min(1).max(15).describe("网易云歌曲 ID 列表"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ songIds }) => {
      const uniqueIds = [...new Set(songIds.map(normalizeId))];
      const results: ParsedSongWiki[] = [];
      for (let i = 0; i < uniqueIds.length; i += WIKI_CONCURRENCY) {
        const batch = uniqueIds.slice(i, i + WIKI_CONCURRENCY);
        const settled = await Promise.allSettled(
          batch.map(async (id) => {
            const body = assertOk(await call("song_wiki_info", { id }), `查询歌曲 ${id} 百科`);
            return parseSongWikiInfo(id, body);
          }),
        );
        for (let idx = 0; idx < settled.length; idx++) {
          const item = settled[idx];
          if (item.status === "fulfilled") {
            results.push(item.value);
          } else {
            results.push(parseSongWikiInfo(batch[idx], null));
          }
        }
      }
      return jsonContent({ count: results.length, items: results });
    },
  );

  server.registerTool(
    "netease_create_playlist",
    {
      title: "新建网易云歌单",
      description:
        "在当前登录网易云账号下新建歌单（可选私密状态和简介）。执行前应先向用户确认歌单名称与整理方案。",
      inputSchema: {
        name: z.string().trim().min(1).max(40).describe("新歌单名称"),
        privacy: z.boolean().default(false).describe("是否设为隐私歌单，默认 false（公开）"),
        description: z.string().trim().max(1000).optional().describe("可选：歌单简介"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ name, privacy, description }) => {
      await requireNeteaseUser(call);
      const body = assertOk(
        await call("playlist_create", {
          name,
          privacy: privacy ? "10" : "0",
          type: "NORMAL",
        }),
        "新建网易云歌单",
      );
      const id = String(body?.id ?? body?.playlist?.id ?? "");
      if (!id) throw new Error("新建歌单未返回有效歌单 ID");
      if (description) {
        await call("playlist_desc_update", { id, desc: description }).catch(() => undefined);
      }
      return jsonContent({ ok: true, id, name, privacy, description: description ?? null });
    },
  );

  server.registerTool(
    "netease_add_tracks_to_playlist",
    {
      title: "批量添加歌曲到网易云歌单",
      description:
        "将一批网易云歌曲 ID 批量添加到指定自建歌单（自动分批并节流防风控）。单次最多 50 首。写入前应先向用户展示分类方案并获得确认。",
      inputSchema: {
        playlistId: z.string().trim().min(1).describe("目标自建歌单 ID"),
        trackIds: z
          .array(z.string().trim().min(1))
          .min(1)
          .max(50)
          .describe("要添加的网易云歌曲 ID 列表"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ playlistId, trackIds }) => {
      await requireNeteaseUser(call);
      const pid = normalizeId(playlistId);
      const uniqueIds = [...new Set(trackIds.map(normalizeId))];
      let batches = 0;
      const warnings: string[] = [];
      for (let i = 0; i < uniqueIds.length; i += TRACK_CHUNK_SIZE) {
        if (i > 0) await delay(250);
        const chunk = uniqueIds.slice(i, i + TRACK_CHUNK_SIZE);
        const res = await call("playlist_tracks", {
          op: "add",
          pid,
          tracks: chunk.join(","),
        });
        const code = Number(res.body?.code ?? res.body?.body?.code ?? res.status);
        // 502 在网易云接口中表示歌单内曲目已存在
        if (code === 502) {
          warnings.push(`部分曲目已存在于歌单 ${pid} 中（已跳过重复项）`);
        } else if (code !== 200) {
          const msg = res.body?.message || res.body?.msg || `code ${code}`;
          throw new Error(`添加歌曲到歌单 ${pid} 失败: ${msg}`);
        }
        batches++;
      }
      return jsonContent({
        ok: true,
        playlistId: pid,
        requestedCount: uniqueIds.length,
        batches,
        ...(warnings.length > 0 ? { warnings } : {}),
      });
    },
  );

  server.registerTool(
    "netease_remove_tracks_from_playlist",
    {
      title: "从网易云歌单批量移除歌曲",
      description:
        "从指定网易云自建歌单中批量移除歌曲。属于破坏性操作，仅在用户明确要求删除/移出时调用；常规归类整理不应从「我喜欢的音乐」中移除曲目。",
      inputSchema: {
        playlistId: z.string().trim().min(1).describe("目标歌单 ID"),
        trackIds: z
          .array(z.string().trim().min(1))
          .min(1)
          .max(50)
          .describe("要移除的网易云歌曲 ID 列表"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ playlistId, trackIds }) => {
      await requireNeteaseUser(call);
      const pid = normalizeId(playlistId);
      const uniqueIds = [...new Set(trackIds.map(normalizeId))];
      let batches = 0;
      for (let i = 0; i < uniqueIds.length; i += TRACK_CHUNK_SIZE) {
        if (i > 0) await delay(250);
        const chunk = uniqueIds.slice(i, i + TRACK_CHUNK_SIZE);
        assertOk(
          await call("playlist_tracks", { op: "del", pid, tracks: chunk.join(",") }),
          `从歌单 ${pid} 移除歌曲`,
        );
        batches++;
      }
      return jsonContent({
        ok: true,
        playlistId: pid,
        removedCount: uniqueIds.length,
        batches,
      });
    },
  );
};
