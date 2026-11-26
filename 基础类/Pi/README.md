# Pi

Pi Agent：https://github.com/earendil-works/pi

本目录是 `~/.pi/agent/` 里自写文件的副本。

## `AGENTS.md` → `~/.pi/agent/AGENTS.md`

全局工作指令，每个会话自动叠加，项目级 `AGENTS.md` 再叠一层。内容：工作原则、Python 环境、高危命令约定、网络代理。

## `deepseek-search.ts` → `~/.pi/agent/extensions/`

把 DeepSeek 服务端联网搜索注入进每次对话请求：在 `before_provider_request` 里追加工具 `web_search_20260209`（`max_uses: 10`），搜索在模型服务端完成，一次请求 = 搜索 + 作答。

- 只在 `provider === "deepseek"` 且模型 `api === "anthropic-messages"` 时注入（OpenAI 兼容端点不认这个工具）。
- 只覆盖主对话循环：压缩 / 摘要 / 缓存预热等内部请求不走这个钩子。

## `models.example.json` → `~/.pi/agent/models.json`

把 DeepSeek 切到 Anthropic 兼容端点（`deepseek-search.ts` 的原生搜索依赖这个），两个模型都显式写满能力字段。改这个文件时注意：

- **`api` / `baseUrl` 写 provider 级就够**，取值顺序是 `model 级 ?? provider 级 ?? 内置目录那条`；model 级只是覆盖。
- **model 条目是「整体替换」，不和内置目录合并**：没写的字段落到硬编码默认值（`reasoning=false`、`input=["text"]`、`contextWindow=128000`、`maxTokens=16384`、`cost` 全 0）。所以 `reasoning` / `input` / `contextWindow` / `maxTokens` / `thinkingLevelMap` / `compat` 必须写全。
- **没重写的模型会半残**：provider 级 `baseUrl` 应用到该 provider 所有模型，但协议只对 `models` 里列出的生效——内置目录里其他 deepseek 模型会拿到 `/anthropic` 却仍是 `openai-completions`。加模型记得一起重写。
- `maxTokens`：flash 100000、v4-pro 384000。`enabledModels`（在 `settings.json`）目前只开 `deepseek/deepseek-flash`，v4-pro 定义了但没启用。
- `cost` 可以不写，只影响界面费用显示和缓存预热判断（DeepSeek 没配 `promptCache`，本来就不预热）。
- 切回 OpenAI 端点：`baseUrl` 改 `https://api.deepseek.com`、`api` 改 `openai-completions`，`deepseek-search.ts` 会自动不注入。

## `permission.ts` → `~/.pi/agent/extensions/`

高危 bash 命令弹确认框，拒绝就阻断这次调用。

- 只按**命令位**判定：按 `;` `&&` `||` `|` `&`、换行、`$()`、反引号切段，每段只看命令名。所以 `docker run --rm`、`npm rm pkg`、`grep 'rm '` 不误报；`rm -rf x`、`find . -delete`、`bash -c 'rm x'` 会弹窗。
- 穿透 `env / time / nohup / nice / ionice / stdbuf / timeout / watch / setsid / xargs / command / exec / builtin` 等前缀找真命令；识别 `find -delete`、`find -exec <高危命令>`；`mkfs` / `mkfs.*` 也算。
- 名单：`rm rmdir unlink shred dd fdisk parted shutdown reboot halt poweroff sudo doas`。
- 局限：按分隔符切分 + 命令名匹配，不是真 shell parser；变量拼的路径、脚本内部的删除看不见。

## `proxy-autodetect.ts` → `~/.pi/agent/extensions/`

pi-web-access 的 proxy 只有全局配置和 per-call 两处，全局配死会在代理没开时把抓取全搞挂。改为每次调用 `fetch_content` / `source_check` / `get_search_content` 前探测 `127.0.0.1:7890`：通就注入 per-call `proxy`，不通就不注入（直连）。

- 探测 300ms 超时、结果缓存 60s；模型自己传了 `proxy`（含 `""` 强制直连）就不插手。
- 只管这三个工具，**不管 bash 里的 `curl` / `git` / `npm`**（那些要手动加 `-x http://127.0.0.1:7890` 之类）。

## `web-search.example.json` → `~/.pi/agent/web-search.json`

pi-web-access 的工具开关，当前值：`webSearch` 关（搜索走 DeepSeek 原生），`sourceCheck` / `fetchContent` / `getSearchContent` 开。代理不在这里配，由 `proxy-autodetect.ts` 注入。
