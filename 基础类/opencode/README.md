# OpenCode

OpenCode：https://github.com/anomalyco/opencode

本目录是 `~/.config/opencode/`、`~/bin/opencode-sandbox` 与 `~/bin/oc` 相关文件的副本与说明。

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

## `AGENTS.md` → `~/.config/opencode/AGENTS.md`

OpenCode 全局指令文件，所有会话自动加载，无需在 `opencode.json` 中额外配置；与项目级 `AGENTS.md` 叠加，冲突时以项目级为准。

- **内容约定**：工作原则（先证伪再采纳、不确定就问、最简实现、先定验证标准）、Python `aiagent` conda 环境、本机 `127.0.0.1:7890` 代理。
- **Python 环境说明**：默认非交互 shell 的 `python` 指向 `base`（3.13）而非 `aiagent`（3.12），因此约定显式使用 `/home/a/miniconda3/envs/aiagent/bin/python`。
- **与沙盒配合**：`opencode-sandbox` 下 `/home/a/miniconda3` 为只读，可正常跑 Python / pytest，给 `aiagent` 安装依赖需在沙盒外执行；高危文件写入已由内核只读沙盒硬隔离，无需额外在指令里做 bash 确认约束。

## `opencode-sandbox` → `~/bin/opencode-sandbox`

用 Bubblewrap（`bwrap`）把 OpenCode 后端服务（`opencode serve`）限制在当前项目目录内可写，防止 Agent 误改工作区外文件与宿主机 `/tmp`。采用「沙盒内常驻后端 + 宿主机薄 TUI 客户端（`--server`）」架构，终端关闭后沙盒后端继续常驻（手动 `stop` 或重启后清空），支持 PC 与手机 SSH 随时接入。

### 部署与用法

- 安装 `bubblewrap`，将脚本放到 `~/bin/opencode-sandbox` 并 `chmod +x ~/bin/opencode-sandbox`（确保 `~/bin` 在 `PATH` 中）。
- 常用命令（进入具体项目目录后运行，不接受额外透传参数）：
  - `opencode-sandbox`：按当前目录启动（或复用已运行的）沙盒内 `opencode serve`，并以薄客户端 `opencode --server <url> --auto` 接入。
  - `opencode-sandbox ls`：列出当前所有运行中的项目沙盒服务（PID、端口、启动时间、工作目录），并自动清理失效记录。
  - `opencode-sandbox stop`：停止当前目录对应的沙盒服务。
  - `opencode-sandbox stop --all`：停止所有运行中的沙盒服务。

### 权限放行与交互保留

- 客户端默认带 `--auto`：自动批准所有未被显式 `deny` 的权限请求（`permission.asked`）。
- 沙盒内 `opencode serve` 通过环境变量注入针对性放行规则，不写宿主机配置文件：

  ```json
  {"permissions":[
    {"action":"read","resource":"*.env","effect":"allow"},
    {"action":"read","resource":"*.env.*","effect":"allow"},
    {"action":"external_directory","resource":"*","effect":"allow"}
  ]}
  ```

- 权限边界说明：
  - `question` 工具（AI 向用户提问、单选/多选表单）走独立的 `Form` 机制，不受 `--auto` 影响，交互选择正常弹出。
  - `build` Agent 默认规则本身为 `*:*:allow`，叠加上述规则后全程无权限弹窗阻塞（后台无人值守时读 `.env` 也不会挂起）。
  - `plan`（禁止编辑代码）与 `explore`（只读探索）等 Agent 的内置 `deny` 约束保持生效。
  - OpenCode 内置的 `browser` / `skill browser` 拒绝规则与 `policies` 硬拒绝不受影响。

### 架构与隔离原理（分层挂载）

- **前后端分离**：
  - 后端：`setsid bwrap ... opencode serve --hostname 127.0.0.1 --port <随机端口>` 在后台常驻运行，配合文件锁防止同目录重复启动；每个项目沙盒生成独立随机 `OPENCODE_PASSWORD`，元数据写入 `~/.local/state/opencode/sandboxes/<workdir_hash>.json`（目录 `0700`、文件 `0600`）。
  - 前端：宿主机直接运行 `OPENCODE_PASSWORD=<pw> opencode --server http://127.0.0.1:<port> --auto`，所有工具调用（shell、文件读写、MCP、插件、PTY）均在沙盒内后端执行；前端处于宿主机原生终端，窗口缩放（`SIGWINCH`）、滚轮与剪贴板均按原生终端行为工作，无需依赖 `tmux`。
- **`bwrap` 分层挂载顺序**（后挂载规则覆盖先挂载的同一路径）：
  1. `--ro-bind / /`：从根 `/` 开始全盘只读（含 `/etc`、`/usr`、`/var`、`/mnt`、`/home` 及其子挂载点）。
  2. `--dev /dev --tmpfs /dev/shm --proc /proc --unshare-pid`：隔离 PID 命名空间并提供干净的 `/dev` 与 `/dev/shm`；不加 `--die-with-parent`，使沙盒后端在终端关闭后继续存活。
  3. `--tmpfs /tmp --tmpfs /var/tmp`：独立内存空目录，宿主机 `/tmp` 与 `/var/tmp` 完全不可见且不可写，沙盒内临时文件随服务停止即销毁。
  4. `--bind "$WORKDIR" "$WORKDIR" --chdir "$WORKDIR"`：仅放开当前工作目录可写（用 `pwd -P` 解析软链接；即使工作目录位于 `/tmp` 子目录下也能正确挂载到 `tmpfs` 之上）。
  5. 挂入 OpenCode 必需的 3 个可写状态/缓存目录：`~/.local/share/opencode`、`~/.local/state/opencode`、`~/.cache/opencode`。
  6. 遮蔽敏感状态路径（必须位于 `--bind` 之后防止被覆盖）：
     - `--tmpfs ~/.local/state/opencode/pty`：隔离沙盒内 PTY 状态与宿主机 PTY daemon。
     - `--tmpfs ~/.local/state/opencode/sandboxes`：防止沙盒内进程读取其他项目沙盒的端口与密码并经 `127.0.0.1` 横向访问其他沙盒。
     - `--ro-bind-data <fd>`（配合 `</dev/null`）：将 `~/.local/state/opencode/service.json` 与 `~/.config/opencode/service.json` 置空只读（仅在文件存在时挂载，避免在宿主机创建空占位文件，且避开 `--ro-bind /dev/null` 在 `nodev` 挂载上触发 `Permission denied` 的问题），防止沙盒内进程连回宿主机无沙盒后台服务。

### 工作目录、并发与安全边界

- **工作目录约束**：禁止在 `/` 下运行；在 `$HOME` 根目录运行会打印警告（整个家目录将可写）。
- **与宿主机普通 `opencode` 并行运行**：宿主机 `opencode` 连宿主机 `service.json` 对应的后台服务，各项目沙盒使用独立端口、密码与私有 `pty`/`/tmp`，互不抢端口、互不干扰。
- **共享会话库说明**：宿主机与各项目沙盒共享 `~/.local/share/opencode/opencode.db`（SQLite WAL 模式支持多进程并发）和 `prompt-history.jsonl`。会话记录本身不绑定特定后端，在某项目沙盒的 TUI 中切换到其他项目的历史会话时，后端仍停留在原项目沙盒内（对其他项目目录只读）；要写入其他项目需接入对应项目的沙盒。
- **本机代理绕过**：脚本内部探测 `127.0.0.1:<port>/api/info` 时显式绕过 `http_proxy` / `https_proxy`，避免被本机代理拦截。
- **安全边界定位**：
  - 当前为“工作区外**只读** + 共享状态目录 + 权限无阻”，兼顾 `~/miniconda3`、`~/.local/bin` 等家目录工具可用性，防护目标是防止 Agent 误改/误删工作区外文件。
  - 若需禁止读取敏感目录，可在 `bwrap` 参数中追加 `--tmpfs "$HOME/.ssh" --tmpfs "$HOME/.gnupg"`。
  - 若需运行不可信恶意代码，应将三个可写状态/缓存目录改为独立沙盒路径，防止通过共享缓存反向影响宿主机 `opencode`。

## `oc` → `~/bin/oc`

用于在任意目录（尤其是手机 SSH 登录后）快速接入正在运行的沙盒会话或宿主机 OpenCode。直接输入 `oc` 运行（不接受额外参数）。将脚本放到 `~/bin/oc` 并 `chmod +x ~/bin/oc`（确保 `~/bin` 在 `PATH` 中，且 shell 配置中没有同名 `alias oc` 遮蔽）。

- **存在活跃沙盒（数量 > 0）**：
  - 扫描 `~/.local/state/opencode/sandboxes/*.json` 并校验进程与 `/api/info` 存活状态（自动清理失效记录）。
  - 列出所有活跃沙盒的项目名、路径与端口（当前目录命中的沙盒排在第 1 位并标记 `[当前目录]`，其余按最近使用时间倒序），并在末尾提供「全局（宿主机 `opencode -c`）」选项。
  - 默认回车选第 1 项，选定沙盒后以 `OPENCODE_PASSWORD=<pw> opencode --server <url> --auto -c "$WORKDIR"` 接入；选定全局则执行 `opencode -c`。
- **没有活跃沙盒（数量 == 0）**：直接执行 `opencode -c`。

### 快速验证方法

```bash
# 1. 在项目目录启动沙盒（Ctrl+C 或退出 TUI 后，后台沙盒服务仍常驻）并查看列表
opencode-sandbox
opencode-sandbox ls

# 2. 在任意目录运行 oc 查看选择菜单（输入 q 退出）
oc

# 3. 验证权限规则（build 放行 .env/question，plan 保持 edit deny）
# 通过 ~/.local/state/opencode/sandboxes/<hash>.json 中的 url/password 执行：
OPENCODE_PASSWORD="<password>" opencode --server "http://127.0.0.1:<port>" debug agents

# 4. 停止当前目录沙盒或全部沙盒
opencode-sandbox stop
opencode-sandbox stop --all
```
