/**
 * 新建歌单
 *
 * params:
 * - name     歌单名
 * - privacy  0 公开 / 10 私密，默认 0
 * - type     NORMAL / VIDEO，默认 NORMAL
 *
 * 响应：`{ code, id, playlist: { id, name, ... } }`
 */

import { createOption } from "../core/option";
import { cookieToJson } from "../core/cookie";
import { NeteaseRequestError } from "../core/response";
import type { NeteaseModule } from "../core/types";

/**
 * 使用客户端接口新建歌单，避免网页通道缺少 os=pc 触发 403 illegal request
 * @param query - 歌单名、隐私设置与类型
 * @param request - 统一 API 请求入口
 * @returns 服务端创建结果
 */
const playlistCreate: NeteaseModule = async (query, request) => {
  const cookie = typeof query.cookie === "string" ? cookieToJson(query.cookie) : query.cookie;
  if (!cookie?.MUSIC_U) {
    throw new NeteaseRequestError({
      status: 301,
      body: { code: 301, msg: "请先登录音乐平台" },
      cookie: [],
    });
  }
  const data = {
    name: query.name,
    privacy: query.privacy ?? 0,
    type: query.type ?? "NORMAL",
  };
  return request("/api/playlist/create", data, {
    ...createOption(query),
    client: undefined,
    crypto: "eapi",
    retry: false,
  });
};

export default playlistCreate;
