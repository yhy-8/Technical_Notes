import net from "node:net";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// pi-web-access 的 proxy 只有两个位置：web-search.json 的全局 proxy，或每次调用传
// proxy 参数。全局 proxy 是硬配置——代理没开时所有抓取都会失败。所以这里不设全局
// proxy，改成每次 fetch_content / source_check / get_search_content 调用前探测一次
// 本地代理端口：开着就注入 per-call proxy，没开就不注入（直连）。
//
// 只在调用时探测，不配置 lockProxy，也不覆盖模型自己传的 proxy。
const HOST = "127.0.0.1";
const PORT = 7890;
const PROXY_URL = `http://${HOST}:${PORT}`;
const PROBE_TIMEOUT_MS = 300;
const CACHE_TTL_MS = 60_000;

const TOOLS = new Set(["fetch_content", "source_check", "get_search_content"]);

let cached: { at: number; up: boolean } | undefined;

/** 端口能连通就认为代理可用。300ms 超时，避免拖慢工具调用。 */
function probe(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: HOST, port: PORT });
    let settled = false;
    const done = (up: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

async function proxyAvailable(): Promise<boolean> {
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.up;
  const up = await probe();
  cached = { at: Date.now(), up };
  return up;
}

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", async (event) => {
    if (!TOOLS.has(event.toolName)) return;

    const input = event.input as { proxy?: unknown };
    // 模型显式指定了 proxy（含 "" 强制直连）就不插手
    if (input.proxy !== undefined) return;

    if (await proxyAvailable()) input.proxy = PROXY_URL;
  });
}
