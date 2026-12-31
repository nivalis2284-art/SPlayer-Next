/**
 * 获取单曲相似歌曲（协同过滤，单次最多返回 5 首）
 *
 * params:
 * - id     歌曲 id
 * - limit  数量，默认 10
 * - offset 偏移，默认 0
 *
 * 响应：`{ code, songs: NeteaseSong[] }`
 */

import { createOption } from "../core/option";
import type { NeteaseModule } from "../core/types";

const simiSong: NeteaseModule = (query, request) => {
  const data = {
    songid: query.id,
    limit: query.limit ?? 10,
    offset: query.offset ?? 0,
  };
  return request("/api/v1/discovery/simiSong", data, createOption(query, "weapi"));
};

export default simiSong;
