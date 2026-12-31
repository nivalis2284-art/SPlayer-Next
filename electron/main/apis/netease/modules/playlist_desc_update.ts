/**
 * 更新歌单描述
 *
 * params:
 * - id    歌单 id
 * - desc  新描述（空字符串清空）
 *
 * 响应：`{ code }`
 */

import { createOption } from "../core/option";
import { cookieToJson } from "../core/cookie";
import { NeteaseRequestError } from "../core/response";
import type { NeteaseModule } from "../core/types";

/**
 * 使用客户端接口更新歌单描述，避免网页通道触发 403 illegal request
 * @param query - 歌单 ID 与新描述
 * @param request - 统一 API 请求入口
 * @returns 服务端更新结果
 */
const playlistDescUpdate: NeteaseModule = async (query, request) => {
  const cookie = typeof query.cookie === "string" ? cookieToJson(query.cookie) : query.cookie;
  if (!cookie?.MUSIC_U) {
    throw new NeteaseRequestError({
      status: 301,
      body: { code: 301, msg: "请先登录音乐平台" },
      cookie: [],
    });
  }
  const data = { id: query.id, desc: query.desc ?? "" };
  return request("/api/playlist/desc/update", data, {
    ...createOption(query),
    client: undefined,
    crypto: "eapi",
    retry: false,
  });
};

export default playlistDescUpdate;
