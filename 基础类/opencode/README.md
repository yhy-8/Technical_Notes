# OpenCode

OpenCode：https://github.com/anomalyco/opencode

本目录是 `~/.config/opencode/` 里相关文件的副本。

## `deepseek-search/index.ts` → `~/.config/opencode/plugins/deepseek-search/index.ts`

把 DeepSeek 的 Search API 注册成 OpenCode V2 的 websearch provider 并设为默认：模型每次调用 `websearch` 都走 DS，不再弹服务商选择框。

- 用 `ctx.websearch.transform` 注册 provider（`id: "deepseek"`），`execute` 调 `POST https://api.deepseek.com/v1/tools/search`。
- API key 从 OpenCode 已保存的 `deepseek` 凭据读取（`ctx.integration.connection.active` / `resolve`），不写进配置或环境变量。
- OpenCode 的 websearch 契约只传 `query`，`count` 无法由模型决定；条数取 DS 服务端默认（10 条），summary 完整返回不截断，非 200 直接抛错（带状态码和响应片段）。
- `WebSearch.Result.time.published` 要毫秒；传秒会显示成 1970 年。
- OpenCode V2 没有 pi 的 `before_provider_request`，无法把内置 `deepseek_web_search` 塞进请求。实测两条路共用同一索引、同一 query 下 10 条结果有 6 条重叠，效果无实质差别，故用 Search API。

## `opencode.json` → `~/.config/opencode/opencode.json`

加载插件。相对路径按配置文件所在目录解析，也可写绝对路径。

- `plugins` 里加 `"./plugins/deepseek-search"`。
- 不用配 `websearch.provider`，插件在 `setup` 里已 `editor.default.set("deepseek")`。
