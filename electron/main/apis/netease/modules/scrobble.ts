import { CLIENT_LOG_DOMAIN, OS_MAP } from "../core/config";
import { cookieToJson } from "../core/cookie";
import { createOption } from "../core/option";
import type { NeteaseModule } from "../core/types";

/**
 * 走客户端日志域名 + eapi + macOS 客户端身份发送播放日志（startplay / play），
 * 避免网页 weapi + os=pc 直连被服务端静默丢弃导致最近播放与听歌时长不入账
 * @param query - 资源标识、日志动作、来源与实际收听秒数
 * @param request - 公共请求层
 * @returns 服务端原始日志响应
 */
const scrobble: NeteaseModule = async (query, request) => {
  const id = String(query.id || "");
  if (!/^\d+$/.test(id) || id === "0")
    return { status: 400, body: { code: 400, msg: "缺少有效的资源 ID" }, cookie: [] };
  const rawAction = String(query.action ?? "play");
  const action =
    rawAction === "startplay" || rawAction === "startPlay"
      ? "startplay"
      : rawAction === "play"
        ? "play"
        : "";
  if (!action) return { status: 400, body: { code: 400, msg: "播放日志动作无效" }, cookie: [] };
  const time = Number(query.time);
  if (action === "play" && (!Number.isFinite(time) || time <= 0))
    return { status: 400, body: { code: 400, msg: "缺少有效的播放时长" }, cookie: [] };

  const resourceType = query.resourceType === "dj" ? "dj" : "song";
  const rawSourceId = String(query.sourceId ?? query.sourceid ?? "").trim();
  const sourceId = /^\d+$/.test(rawSourceId) && rawSourceId !== "0" ? rawSourceId : "";
  const rawSource =
    typeof query.source === "string" && query.source.trim() ? query.source.trim() : "";
  const source = rawSource || (sourceId ? "list" : resourceType === "dj" ? "djradio" : "song");
  const end = query.end === "interrupt" ? "interrupt" : "playend";
  const content = sourceId ? `id=${sourceId}` : "";

  const json =
    action === "startplay"
      ? {
          id,
          type: resourceType,
          mainsite: "1",
          mainsiteWeb: "1",
          content,
        }
      : {
          type: resourceType,
          wifi: 0,
          download: 0,
          id,
          time,
          end,
          source,
          sourceId,
          mainsite: "1",
          mainsiteWeb: "1",
          content,
        };

  const rawSession =
    typeof query.cookie === "string"
      ? cookieToJson(query.cookie)
      : ((query.cookie as Record<string, string> | undefined) ?? {});
  // 已登录态剔除残留游客 token，避免日志后端按匿名会话归因
  const session = { ...rawSession };
  if (session.MUSIC_U) delete session.MUSIC_A;

  return request(
    "/api/feedback/weblog",
    { logs: JSON.stringify([{ action, json }]) },
    {
      ...createOption(query, "eapi"),
      client: undefined,
      crypto: "eapi",
      domain: CLIENT_LOG_DOMAIN,
      cookie: { ...session, ...OS_MAP.osx },
    },
  );
};
export default scrobble;
