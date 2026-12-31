import { describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

vi.mock("@main/apis/netease", () => ({ callNetease: vi.fn() }));

import {
  parseSongWikiInfo,
  registerNeteasePlaylistTools,
  type NeteaseCaller,
} from "./neteasePlaylistTools";

interface RegisteredTool {
  handler: (args: any) => Promise<{ content: Array<{ type: string; text: string }> }>;
}

const createHarness = (call: NeteaseCaller) => {
  const tools = new Map<string, RegisteredTool>();
  const fakeServer = {
    registerTool: (name: string, _config: unknown, handler: RegisteredTool["handler"]) => {
      tools.set(name, { handler });
    },
  } as unknown as McpServer;

  registerNeteasePlaylistTools(fakeServer, call);

  const invoke = async <T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
    const tool = tools.get(name);
    if (!tool) throw new Error(`Tool not registered: ${name}`);
    const res = await tool.handler(args);
    return JSON.parse(res.content[0].text) as T;
  };

  return { tools, invoke };
};

describe("网易云歌单整理 MCP 工具", () => {
  it("正确提取 song_wiki_info 的曲风/语种/BPM/创作信息/关联歌单并剔除歌词", () => {
    const parsed = parseSongWikiInfo("1839474019", {
      code: 200,
      data: {
        blocks: [
          {
            positionCode: "songDetailNewSongWiki",
            rnData: {
              blocks: [
                {
                  blockCode: "wikiSubBlockSongInfoVo",
                  blockInfo: {
                    wikiSubElementVos: [
                      { title: "作词", wikiSubMetaVos: [{ text: "Guiano" }] },
                      { title: "作曲", wikiSubMetaVos: [{ text: "Guiano" }] },
                      { title: "编曲", wikiSubMetaVos: [{ text: "Guiano" }] },
                    ],
                  },
                },
                {
                  blockCode: "wikiSubBlockBaseInfoVo",
                  blockInfo: {
                    wikiSubElementVos: [
                      { title: "曲风", wikiSubMetaVos: [{ text: "二次元-同人作品" }] },
                      { title: "推荐标签", wikiSubMetaVos: [{ text: "悲伤" }] },
                      { title: "语种", content: "日语" },
                      { title: "发行时间", content: "2021-03-24" },
                      { title: "BPM", content: "80" },
                    ],
                  },
                },
              ],
            },
          },
          {
            positionCode: "songWikiSimPlaylist",
            rnData: {
              simPlaylist: [{ name: "kaf(花谱)精选" }, { name: "V.W.P 虚拟魔女现象" }],
            },
          },
          {
            positionCode: "songWikiSimSongs",
            rnData: {
              simSongs: [{ id: 836685, name: "さよならイノセンス", artists: [{ name: "鹿乃" }] }],
            },
          },
        ],
      },
    });

    expect(parsed).toEqual({
      id: "1839474019",
      genres: ["二次元-同人作品"],
      tags: ["悲伤"],
      language: "日语",
      bpm: "80",
      releaseDate: "2021-03-24",
      credits: { lyricist: ["Guiano"], composer: ["Guiano"], arranger: ["Guiano"] },
      relatedPlaylists: ["kaf(花谱)精选", "V.W.P 虚拟魔女现象"],
      similarSongs: [{ id: "836685", name: "さよならイノセンス", artists: ["鹿乃"] }],
    });
  });

  it("netease_list_playlists 校验登录态、识别红心歌单并按 scope 过滤", async () => {
    const call = vi.fn<NeteaseCaller>(async (name) => {
      if (name === "user_account") {
        return {
          status: 200,
          body: { code: 200, profile: { userId: 42, nickname: "Nival_X" } },
        };
      }
      if (name === "user_playlist") {
        return {
          status: 200,
          body: {
            code: 200,
            more: false,
            playlist: [
              {
                id: 100,
                name: "我喜欢的音乐",
                specialType: 5,
                trackCount: 120,
                creator: { userId: 42 },
              },
              { id: 101, name: "术力口", specialType: 0, trackCount: 30, creator: { userId: 42 } },
              {
                id: 200,
                name: "别人创建的歌单",
                specialType: 0,
                trackCount: 50,
                creator: { userId: 99 },
              },
            ],
          },
        };
      }
      throw new Error(`Unexpected call: ${name}`);
    });

    const { invoke } = createHarness(call);
    const created = await invoke("netease_list_playlists", { scope: "created" });
    expect(created.likedPlaylistId).toBe("100");
    expect(created.playlists.map((p: any) => p.id)).toEqual(["100", "101"]);

    const all = await invoke("netease_list_playlists", { scope: "all" });
    expect(all.playlists.map((p: any) => p.id)).toEqual(["100", "101", "200"]);
  });

  it("netease_get_playlist_tracks 支持 excludePlaylistIds 自动剔除已归类歌曲并按需补全详情", async () => {
    const call = vi.fn<NeteaseCaller>(async (name, params) => {
      if (name === "playlist_detail" && params?.id === "100") {
        return {
          status: 200,
          body: {
            code: 200,
            playlist: {
              id: 100,
              name: "我喜欢的音乐",
              tracks: [
                {
                  id: 1,
                  name: "Song 1",
                  ar: [{ name: "Artist A" }],
                  al: { name: "Alb 1" },
                  dt: 200000,
                },
              ],
              trackIds: [{ id: 1 }, { id: 2 }, { id: 3 }],
            },
          },
        };
      }
      if (name === "playlist_detail" && params?.id === "101") {
        return {
          status: 200,
          body: { code: 200, playlist: { id: 101, name: "日语歌", trackIds: [{ id: 2 }] } },
        };
      }
      if (name === "song_detail") {
        expect(params?.ids).toBe("3");
        return {
          status: 200,
          body: {
            code: 200,
            songs: [
              {
                id: 3,
                name: "Song 3",
                ar: [{ name: "Artist C" }],
                al: { name: "Alb 3" },
                dt: 180000,
              },
            ],
          },
        };
      }
      throw new Error(`Unexpected call: ${name}`);
    });

    const { invoke } = createHarness(call);
    const result = await invoke("netease_get_playlist_tracks", {
      playlistId: "100",
      offset: 0,
      limit: 50,
      excludePlaylistIds: ["101"],
    });

    expect(result.totalTracks).toBe(3);
    expect(result.filteredTotal).toBe(2);
    expect(result.excludedTrackCount).toBe(1);
    expect(result.tracks.map((t: any) => t.id)).toEqual(["1", "3"]);
  });

  it("netease_create_playlist 与 netease_add_tracks_to_playlist 正常写入并兼容 502 重复项", async () => {
    const call = vi.fn<NeteaseCaller>(async (name, params) => {
      if (name === "user_account") {
        return { status: 200, body: { code: 200, profile: { userId: 42, nickname: "Nival_X" } } };
      }
      if (name === "playlist_create") {
        expect(params).toEqual({ name: "深夜日系", privacy: "10", type: "NORMAL" });
        return { status: 200, body: { code: 200, id: 888 } };
      }
      if (name === "playlist_desc_update") {
        expect(params).toEqual({ id: "888", desc: "适合深夜写代码" });
        return { status: 200, body: { code: 200 } };
      }
      if (name === "playlist_tracks") {
        return { status: 200, body: { code: 502, message: "歌单内歌曲重复" } };
      }
      throw new Error(`Unexpected call: ${name}`);
    });

    const { invoke } = createHarness(call);
    const created = await invoke("netease_create_playlist", {
      name: "深夜日系",
      privacy: true,
      description: "适合深夜写代码",
    });
    expect(created).toEqual({
      ok: true,
      id: "888",
      name: "深夜日系",
      privacy: true,
      description: "适合深夜写代码",
    });

    const added = await invoke("netease_add_tracks_to_playlist", {
      playlistId: "888",
      trackIds: ["1", "2", "1"],
    });
    expect(added.ok).toBe(true);
    expect(added.requestedCount).toBe(2);
    expect(added.warnings).toHaveLength(1);
  });
});
