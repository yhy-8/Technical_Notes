# OpenCode

OpenCode：https://github.com/anomalyco/opencode

本目录是 `~/.config/opencode/` 与 `~/bin/opencode-sandbox` 相关文件的副本与说明。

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

用 Bubblewrap（`bwrap`）把 OpenCode 限制在当前项目目录内可写，防止 Agent 误改工作区外文件与宿主机 `/tmp`。权限层面默认全放行（`--auto` + allow-all），安全边界完全由文件系统隔离承担。

### 部署与用法

- 安装 `bubblewrap`，将脚本放到 `~/bin/opencode-sandbox` 并 `chmod +x ~/bin/opencode-sandbox`（确保 `~/bin` 在 `PATH` 中）。
- 常用命令（进入具体项目目录后运行）：
  - `opencode-sandbox`：以 `opencode --standalone --auto` 启动沙盒会话（默认全放行）。
  - `opencode-sandbox -c`：以 `-` 开头的参数透传给 `opencode --standalone --auto`；`--auto` 已默认开启，无需再手动加。
  - `opencode-sandbox opencode run "..."`：显式调用 `opencode` 时，若未指定 `--standalone`/`--server` 会自动补上 `--standalone`；`run` 子命令额外补 `--auto`。
  - `opencode-sandbox bash` 或 `opencode-sandbox -- <命令> [参数...]`：在沙盒内执行任意命令。

### 权限全放行

- 启动参数默认带 `--auto`：自动批准所有未被显式 `deny` 的请求。
- 同时通过环境变量注入 allow-all 规则，不写宿主机配置文件：

  ```bash
  export OPENCODE_CONFIG_CONTENT='{"permissions":[{"action":"*","resource":"*","effect":"allow"}]}'
  ```

  该规则最后加载，会覆盖默认的 `.env` `ask`，也会覆盖项目和全局 `permissions` 里的 `ask`/`deny`（agent 级规则仍在它之后生效），因此不依赖 TUI 的 auto 开关。
- 注意：
  - OpenCode 自身会在每个 agent 规则末尾追加 `browser` 与 `skill browser` 的 `deny`，属于硬编码，无法通过配置去掉；当前 TUI 没有 browser 工具，实际不影响。
  - `policies` 里的硬拒绝仍然生效，不会被 allow-all 覆盖。
  - 其他子命令（如 `debug`、`models`）不接受 `--auto`，脚本只在根级命令和 `run` 子命令注入，避免 `Unrecognized flag`。

### 隔离原理（分层挂载）

`bwrap` 按参数顺序逐层覆盖挂载，后挂载的规则覆盖先挂载的同一路径：

1. `--ro-bind / /`：从根 `/` 开始全盘只读（含 `/etc`、`/usr`、`/var`、`/mnt`、`/home` 及其子挂载点）。
2. `--dev /dev --tmpfs /dev/shm --proc /proc --unshare-pid --die-with-parent`：隔离 PID 命名空间、提供干净的 `/dev` 与 `/dev/shm`、随父进程退出自动清理。
3. `--tmpfs /tmp --tmpfs /var/tmp`：给沙盒盖一层独立的内存空目录，不与 `--ro-bind / /` 冲突——宿主机 `/tmp` 与 `/var/tmp` 完全不可见且不可写，沙盒内临时文件退出即销毁。
4. `--bind "$WORKDIR" "$WORKDIR" --chdir "$WORKDIR"`：仅放开当前工作目录可写（用 `pwd -P` 解析软链接；即使工作目录位于 `/tmp/某子目录` 下也能正确挂载到 `tmpfs` 之上）。
5. 挂入 OpenCode 必需的 3 个可写状态/缓存目录：`~/.local/share/opencode`、`~/.local/state/opencode`、`~/.cache/opencode`。

### 关键防逃逸与避坑细节

- **必须屏蔽宿主机后台服务并强制 `--standalone`**（最容易导致沙盒彻底失效的坑）：
  - OpenCode 默认会通过 `~/.local/state/opencode/service.json` 连接宿主机后台无沙盒运行的 `opencode serve --service`（及 `/tmp/opencode-pty-<uid>/*.sock` 的 `opencode-pty daemon`）。
  - 如果不加 `--standalone` 且不屏蔽状态文件，沙盒里只跑了个 TUI 前端，所有文件写入和命令执行仍由宿主机后台服务执行，沙盒完全无效。
  - 脚本采取三层防线：默认/自动注入 `--standalone`、`--tmpfs ~/.local/state/opencode/pty` 隔离 PTY 状态、用 `--ro-bind-data` 将 `~/.local/state/opencode/service.json` 与 `~/.config/opencode/service.json` 置空只读（须按 `[[ -e ... ]]` 判断存在后再挂载，避免在宿主机创建空占位文件；且放在 `--bind "$WORKDIR"` 之后防止被覆盖）。
  - 注意不要用 `--ro-bind /dev/null <file>` 遮蔽普通文件：在 `nodev` 挂载上打开设备节点会报 `Permission denied`；改用 `--ro-bind-data <fd> <file>` + `3</dev/null` 挂载 0 字节只读常规文件更干净。
- **`/tmp` 必须用 `--tmpfs` 而非 `--bind`，也不能直接只读**：
  - `--bind /tmp /tmp` 会直接穿透宿主机 `/tmp` 并暴露宿主机 `opencode-pty` socket。
  - 若去掉 `--tmpfs /tmp` 让 `/tmp` 跟着 `/` 只读，不仅会读到宿主机 `/tmp` 文件，还会让 `opencode-pty`、bash heredoc、编译/测试工具因无法写 `/tmp` 报错。
- **工作目录约束**：
  - 禁止在 `/` 下运行；尽量不要在 `$HOME` 根目录直接运行（会把整个家目录挂成可写，脚本会打印警告）。
- **不要加 `--new-session`（否则缩放终端画面错乱）**：
  - `--new-session` 会调用 `setsid()` 使沙盒进程脱离控制终端前台进程组，终端窗口缩放时内核发出的 `SIGWINCH` 无法送达沙盒内的 TUI，导致画面不跟随缩放并出现错位/花屏。
  - `--new-session` 原本用于防御旧内核的 `TIOCSTI` 终端注入；Linux 6.2+ 默认 `dev.tty.legacy_tiocsti=0` 已在内核层禁用非特权 `TIOCSTI`，因此去掉 `--new-session` 既解决缩放问题也不引入 `TIOCSTI` 风险。

### 与宿主机普通 `opencode` 并行运行及安全边界

- **并行运行互不干扰**：宿主机 `opencode` 连 `opencode serve --service`，`opencode-sandbox` 跑独立 `--standalone` 与私有 `pty`/`/tmp`，先开宿主机 `opencode` 再开 `opencode-sandbox` 不会抢端口也不会顶掉宿主机服务。
- **共享会话库注意**：两边共享 `~/.local/share/opencode/opencode.db`（SQLite WAL 模式支持多进程并发）和 `prompt-history.jsonl`，会话记录互通，但**不要在两边同时 `-s` 续聊同一个 session ID**。
- **安全边界定位**：
  - 当前是“工作区外**只读** + 共享状态目录 + 权限全放行”，兼顾 `~/miniconda3`、`~/.local/bin` 等家目录工具可用性；它防的是 Agent 误改/误删工作区外文件，不是命令审计或 prompt 拦截。
  - 若还希望禁止**读取**敏感目录，可在 `ARGS` 中追加 `--tmpfs "$HOME/.ssh" --tmpfs "$HOME/.gnupg"`。
  - 若需在沙盒内运行不可信恶意代码，应将三个可写状态/缓存目录改为独立沙盒路径（如 `~/.local/share/opencode-sandbox` 等），防止通过共享缓存反向污染宿主机 `opencode`。

### 快速验证方法

```bash
# 在项目目录执行，验证：宿主机 /tmp 不可见、工作区外不可写、工作区内可写
touch /tmp/host_probe
opencode-sandbox bash -c '
  test ! -e /tmp/host_probe && echo "宿主机/tmp已隐藏"
  ! touch ~/outside_probe 2>/dev/null && echo "工作区外已只读"
  touch /tmp/sandbox_only && echo "沙盒私有/tmp可写"
'
test ! -e /tmp/sandbox_only && echo "宿主机/tmp未被写入"
rm -f /tmp/host_probe
```

```bash
# 验证权限规则已注入（应能看到 permissions allow-all）
opencode-sandbox opencode debug config
```
