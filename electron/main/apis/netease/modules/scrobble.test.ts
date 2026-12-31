import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CLIENT_LOG_DOMAIN, OS_MAP } from "../core/config";
import type { RequestFn } from "../core/types";
import scrobble from "./scrobble";

const response = { status: 200, body: { code: 200, data: "success" }, cookie: ["server=value"] };

describe("客户端 eapi 播放日志", () => {
  it("startplay 与 play 走 clientlog 域名、eapi 加密和 macOS 客户端身份", async () => {
    const captured: Array<{ path: string; logs: unknown; options: Record<string, unknown> }> = [];
    const request: RequestFn = async (path, data, options) => {
      captured.push({
        path,
        logs: JSON.parse(String(data.logs)),
        options: options as Record<string, unknown>,
      });
      return response;
    };

    await scrobble(
      {
        id: "1846515862",
        action: "startPlay",
        sourceId: "456",
        cookie: { MUSIC_U: "u-token", MUSIC_A: "anon-token" },
      },
      request,
    );
    await scrobble(
      {
        id: "1846515862",
        action: "play",
        time: 255,
        source: "list",
        sourceId: "456",
        end: "playend",
        cookie: { MUSIC_U: "u-token", MUSIC_A: "anon-token" },
      },
      request,
    );

    assert.equal(captured.length, 2);
    assert.equal(captured[0].path, "/api/feedback/weblog");
    assert.equal(captured[0].options.crypto, "eapi");
    assert.equal(captured[0].options.client, undefined);
    assert.equal(captured[0].options.domain, CLIENT_LOG_DOMAIN);
    assert.deepEqual(captured[0].options.cookie, { MUSIC_U: "u-token", ...OS_MAP.osx });
    assert.deepEqual(captured[0].logs, [
      {
        action: "startplay",
        json: {
          id: "1846515862",
          type: "song",
          mainsite: "1",
          mainsiteWeb: "1",
          content: "id=456",
        },
      },
    ]);

    assert.deepEqual(captured[1].logs, [
      {
        action: "play",
        json: {
          type: "song",
          wifi: 0,
          download: 0,
          id: "1846515862",
          time: 255,
          end: "playend",
          source: "list",
          sourceId: "456",
          mainsite: "1",
          mainsiteWeb: "1",
          content: "id=456",
        },
      },
    ]);
  });

  for (const resourceType of ["song", "dj"] as const) {
    for (const action of ["startplay", "play"] as const) {
      it(`${resourceType} 的 ${action} 正确构建参数并透传响应`, async () => {
        let count = 0;
        const request: RequestFn = async (path, data, options) => {
          count++;
          assert.equal(path, "/api/feedback/weblog");
          assert.equal(options.client, undefined);
          assert.equal(options.crypto, "eapi");
          assert.equal(options.domain, CLIENT_LOG_DOMAIN);
          const logs = JSON.parse(String(data.logs));
          assert.equal(logs[0].action, action);
          assert.equal(logs[0].json.id, "123");
          assert.equal(logs[0].json.type, resourceType);
          return response;
        };
        assert.equal(
          await scrobble(
            { id: 123, action, resourceType, time: action === "play" ? 256 : undefined },
            request,
          ),
          response,
        );
        assert.equal(count, 1);
      });
    }
  }

  it("业务响应原样返回，不将失败包装为成功", async () => {
    const failure = { status: 502, body: { code: 502, msg: "拒绝" }, cookie: [] };
    assert.equal(await scrobble({ id: 123, time: 90 }, async () => failure), failure);
  });

  it("开始日志无需时长，结束日志必须携带有效的实际时长", async () => {
    let count = 0;
    const request: RequestFn = async () => {
      count++;
      return response;
    };
    for (const query of [
      { id: "0", time: 1 },
      { id: 123, action: "wrong" },
      ...[0, -1, Infinity, NaN].map((time) => ({ id: 123, time })),
    ]) {
      assert.equal((await scrobble(query, request)).status, 400);
    }
    assert.equal(count, 0);
    assert.equal((await scrobble({ id: 123, action: "startplay" }, request)).status, 200);
    assert.equal(count, 1);
  });
});
