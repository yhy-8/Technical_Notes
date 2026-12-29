# 基于 OpenSSH 的零配置跨设备 Agent 操控底座

用纯 OpenSSH 原生机制 + 标准 stdio MCP（零第三方依赖），让运行在云端的 AI Agent（OpenCode、Claude Code、Antigravity 等任意支持 MCP 的客户端）零端口分配、零设备登记地自动发现并操控 NAT 后的 Linux / 树莓派 / Windows 设备。

本文记录核心架构、关键实现机制与跨平台实测踩坑，足够直接照着从零复现或交给 AI 按自身环境定制实现。

---

## 一、设计目标与方案取舍

相比 FRP、ZeroTier / Tailscale、自建 WebSocket Agent 或固定端口 SSH 跳板，这套思路的核心取舍是把网络、认证、多路复用全部交给操作系统自带的 OpenSSH：

- **0 新增公网端口**：端侧全部复用云端已有 SSH 端口（如 22）主动外连，防火墙零改动。
- **0 额外云端常驻服务**：云端仅复用系统原有 `sshd`；MCP Hub 随 Agent 会话按需拉起和销毁，空闲 0 进程 / 0 内存。
- **0 端口分配、0 设备登记表**：每台受控机把本地回环 `sshd` 反向映射为云端一个 Unix Domain Socket（`/home/<tunnel_user>/sockets/<节点名>__<用户名>.sock`），云端每次调用自动扫目录发现，断线重连自动覆盖旧 socket。
- **零第三方依赖、Agent 无关**：云端 Hub 与端侧 Agent 仅用 Python 3.9+ 标准库；对外是标准 stdio MCP，任何支持 MCP 的 Agent 均可零改动接入。
- **端侧极轻、权限最小化**：受控端只跑普通用户权限的回环 `sshd` + 反向隧道（Linux 合计 < 8MB），收到指令才按次拉起无状态 Agent、执行完立即退出。

---

## 二、核心架构与双层 SSH 信任模型

```text
任意客户端 (PC / 手机 Termux) ── SSH ──▶ 云端 AI Agent (如 OpenCode / bwrap 沙盒)
                                              └─ 按需子进程: node_hub.py (stdio MCP)
                                                   │ 自动扫描 /home/<tunnel_user>/sockets/*.sock
                                                   ▼ (内层 SSH + ControlMaster 复用, ~150ms)
                                        /home/<tunnel_user>/sockets/<节点名>__<用户名>.sock
                                                   ▲ (外层低权反向 SSH -R)
                                   ┌───────────────┴───────────────┐
                            [Linux / 树莓派]                 [Windows 10/11]
                        systemd --user (2 units)       pythonw.exe 单进程无窗守护
                        回环 sshd(127.0.0.1:22022)     回环 sshd(127.0.0.1:22022)
                                   └─ 收到请求按次拉起 node_agent.py (stdin/stdout JSON)
```

### 为什么必须用两把固定密钥（双向通信 ≠ 双向认证）

SSH 通道的数据流是双向的，但**身份认证是单向的（客户端向服务端验身）**。这里实际是**方向相反的两层嵌套 SSH**，绝不能合并共用同一把私钥：

| 层次 | 连接方向 | 客户端 → 服务端 | 密钥与分发范围 | 权限边界 |
| :--- | :--- | :--- | :--- | :--- |
| **外层隧道** | 受控端 → 云端 | 端侧 `ssh -NT -R` → 云端 `sshd`（专用 `nologin` 账号） | **隧道密钥**（私钥分发给所有受控机，全端共用） | 仅做“低权访客卡”：云端锁死无 shell、无 TCP 端口转发，只允许建远端 Unix Socket。单台设备失守或私钥泄露时，既进不了云端，也无法横向操控其他设备。 |
| **内层控制** | 云端 → 受控端 | 云端 `node_hub.py` → 端侧回环 `sshd`（`127.0.0.1:22022`） | **Hub 密钥**（私钥**永不出云端**；端侧只存 `.pub` 公钥） | 仅做“总控验身”：端侧 `authorized_keys` 强制 `restrict,command="<agent>"`，防止本机其他进程或云端低权隧道账号未经授权执行命令。 |

---

## 三、核心实现要点

### 1. 云端 `sshd` 隔离配置（Linux）

云端建一个无密码、登录 shell 为 `/usr/sbin/nologin` 的专用隧道账号（如 `tunnel`），建好 `/home/tunnel/sockets`（属主归该账号，`755`），在 `/etc/ssh/sshd_config.d/99-node-tunnel.conf` 写入：

```sshdconfig
Match User tunnel
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    PubkeyAuthentication yes
    AllowTcpForwarding remote
    GatewayPorts no
    PermitOpen none
    PermitListen none
    AllowStreamLocalForwarding remote
    StreamLocalBindUnlink yes
    StreamLocalBindMask 0117
    PermitTTY no
    X11Forwarding no
    AllowAgentForwarding no
    PermitUserRC no
    ClientAliveInterval 15
    ClientAliveCountMax 3
```

关键点：
- **必须用 `AllowTcpForwarding remote` + `PermitOpen none` + `PermitListen none` 组合**：OpenSSH 10 中 `AllowTcpForwarding no` 会连带封掉 StreamLocal（Unix Socket）转发，上述组合才能在封死全部 TCP 端口转发的同时仅放行远端 Unix Socket。
- **`StreamLocalBindUnlink yes`**：端侧断网重连时自动顶替残留的旧 `.sock`，否则重连会报 `remote port forwarding failed`。
- **`StreamLocalBindMask 0117`**：将生成的 socket 权限收紧为 `0660`，避免云端其他普通用户访问。
- **`authorized_keys` 防篡改**：`/home/tunnel/.ssh/authorized_keys` 属主设 `root:root`（`644`），内容加限制前缀：`restrict,port-forwarding <隧道公钥>`。
- 确认 `/etc/ssh/sshd_config` 含 `Include /etc/ssh/sshd_config.d/*.conf`，用 `sshd -t` 与 `sshd -T -C user=tunnel` 校验策略真正生效后再 `reload`。

### 2. 云端 MCP Hub（`node_hub.py`）

单文件纯标准库 stdio MCP 服务，核心只需实现 4 块逻辑：

1. **自动发现与毫秒级探活**：
   - 扫描 `sockets_dir/*.sock`，文件名固定 `<safe_name>__<safe_user>.sock`（用 `rsplit("__", 1)` 拆分；节点名清洗后禁止含 `__`）。
   - 用 `socket(AF_UNIX, SOCK_STREAM)` 设短超时（如 `0.35s`）做 `connect()` 探活；离线或残留的僵尸 socket 立即返回 `online: false`，绝不阻塞 MCP。
2. **零外部工具的 `ProxyCommand`**：
   - 无需云端装 `nc` / `socat`：脚本自身加一个 `--proxy <sock>` 内部模式，用标准库 `selectors` 做 `stdin/stdout ↔ AF_UNIX` 双向字节流转发。
3. **SSH `ControlMaster` 长连接复用**：
   - 调用节点时组装 `ssh -T`，启用 `BatchMode=yes`、`IdentitiesOnly=yes`、`StrictHostKeyChecking=accept-new`、`HostKeyAlias=<name>`、`ControlMaster=auto`、`ControlPersist=600`、`ProxyCommand="<python> <self> --proxy <sock>"`，首连建好后后续单次调用约 ~150ms；若返回 `255`（复用连接失效），自动删旧 mux socket 重试一次。
   - 若云端 Agent 运行在只读沙盒（如 `bwrap`）内，将 `ControlPath` 与 `UserKnownHostsFile` 指向可写目录（如 `/tmp/node-hub-ssh`）。
4. **紧凑 MCP 工具面**：
   - 固定暴露 5 个高内聚工具：`node_list(probe_info?)`、`node_read`、`node_edit`、`node_search`、`node_exec`。
   - MCP stdio 读写同时兼容 NDJSON（每行一条 JSON-RPC）与 LSP 风格 `Content-Length:` 帧头，适配不同客户端实现。

### 3. 端侧无状态执行器（`node_agent.py`）

同样单文件纯标准库，跨 Linux / Windows 复用同一份代码：

- **极简无状态协议**：由端侧 `sshd` 按次拉起，从 `stdin` 读取 1 个 JSON 请求，路由到 `info / read / edit / search / exec` 处理器，向 `stdout` 写 1 行紧凑 JSON 后退出。
- **路径与策略校验**：从 `agent.json`（用 `utf-8-sig` 读取以免疫 Windows BOM）加载 `name`、`default_cwd`、`readonly_paths`、`deny_paths`。所有目标路径先 `os.path.realpath` 解析防软链逃逸，判断包含关系时用 `os.path.normcase` + `os.path.commonpath`（防止 Windows 大小写差异绕过）。
- **原子编辑与紧凑返回**：`edit` 支持精确 `old_text/new_text` 替换（多处命中时报错并给出行号，防误改）与新建/追加，采用同目录临时文件 + `os.replace` 原子写回，只返回截断后的 unified diff 节省上下文 token；`read` 带行号并按字节截断、自动识别二进制文件；`search` 优先调用本机 `rg`，缺失时回退纯 Python 遍历。
- **命令执行与防失控**：Linux 用 `bash/sh -c` + `start_new_session=True`，超时时向整个进程组发 `SIGTERM → SIGKILL`；Windows 用 `pwsh/powershell` + `CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW`，超时用 `taskkill /F /T` 清理整棵进程树。
- **可选内核级硬隔离**：如果后续想把端侧权限从“当前普通用户”进一步收紧到指定目录，无需改任何代码，直接在 Linux 端 `authorized_keys` 的 `command=` 前套一层 `bwrap` 即可。

### 4. 端侧常驻接入

**通用规则**：
- 本机回环 `sshd` 只监听 `127.0.0.1:22022`（与系统 22 端口完全解耦），禁密码、禁 TTY、禁各类转发、仅允许公钥登录并强制 `restrict,command=...`。
- 反向隧道命令统一形态：
  ```bash
  ssh -NT -i <tunnel_key> -p <cloud_port> \
    -o BatchMode=yes -o IdentitiesOnly=yes \
    -o StrictHostKeyChecking=accept-new -o ExitOnForwardFailure=yes \
    -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
    -R /home/tunnel/sockets/<name>__<user>.sock:127.0.0.1:22022 \
    tunnel@<cloud_host>
  ```

**Linux / 树莓派**：
- 只需装好 `openssh-server`（若本机不需要对外开放 22 端口，同时 `systemctl disable --now ssh.socket ssh.service`；需要保留局域网直连则保持不动）。
- 注册 2 个用户态 `systemd --user` 服务（`sshd -D -e -f ~/.config/myai/sshd_config` 与反向隧道 `ssh -NT -R ...`），配 `Restart=always`。
- 无头设备（如树莓派）需执行 `sudo loginctl enable-linger "$USER"`，保证重启未登录桌面也会自动上线。

**Windows 10 / 11（可完全零提权落地）**：
- `sshd.exe` 既可用系统内置 `OpenSSH.Server`，也可直接下载微软官方 `PowerShell/Win32-OpenSSH` 便携版 `OpenSSH-Win64.zip` 解压到用户目录（无需管理员、不碰系统服务）。
- **为什么普通用户态也能跑 `sshd.exe`**：Win32-OpenSSH 源码（`win32_usertoken_utils.c`）在非 `SYSTEM` 运行且登录用户 SID 与当前进程一致（`EqualSid`）时，直接通过 `OpenProcessToken` + `CreateProcessAsUserW` 创建会话，因此同用户公钥登录完全不需要 `SYSTEM` 或管理员权限，也天然满足最小权限原则。
- 后台保活用与 Python 同目录的 `pythonw.exe`（GUI 子系统）运行一个带单实例互斥锁的 `.pyw` 守护脚本，双线程拉起 `sshd.exe` 与 `ssh.exe`；管理员模式可注册 `-RunLevel Limited` 的登录计划任务，普通用户直接写 `HKCU:\Software\Microsoft\Windows\CurrentVersion\Run`。

---

## 四、实测踩过的关键坑（避坑清单）

这部分是真机跑通 Linux + 树莓派 + Windows 11 后最容易反复浪费时间的细节：

1. **OpenSSH 10 的 StreamLocal 转发陷阱**：`AllowTcpForwarding no` 会连带拒绝 `-R /path/to.sock:...`，必须改用 `AllowTcpForwarding remote` + `PermitOpen none` + `PermitListen none` + `AllowStreamLocalForwarding remote`。
2. **替换私钥后误送旧公钥**：端侧把通用隧道私钥拷到 `~/.ssh/` 时，若同目录存在同名 `.pub` 文件或未加 `-o IdentitiesOnly=yes`，OpenSSH 可能先拿旧公钥试探导致认证失败；务必删掉同名 `.pub` 并固定 `IdentitiesOnly=yes`。
3. **Windows 11 预览版 / WSUS 无法装内置 `OpenSSH.Server`**：`Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0` 常耗时数分钟后报 `0x800f0954`（找不到源文件）；直接回退微软官方 GitHub `Win32-OpenSSH` 便携包 `OpenSSH-Win64.zip` 最稳。
4. **Windows 11 默认终端忽略 `-WindowStyle Hidden`**：Windows 11 默认将控制台托管给 Windows Terminal，导致后台用 `powershell.exe -WindowStyle Hidden` 拉起的保活脚本依然在桌面常驻黑框；必须改用 GUI 子系统的 `pythonw.exe` + 子进程 `CREATE_NO_WINDOW`。
5. **Win32-OpenSSH 每次远端调用都弹 `cmd.exe` 黑框（甚至滞留桌面）**：
   - 根因：Win32-OpenSSH `w32fd.c` 拉起 `sshd-session.exe` 时强制传了 `DETACHED_PROCESS`，随后 `sshd-session.exe` 通过 `posix_spawn` 拉起 `cmd.exe /c ...` 时默认不带 `CREATE_NO_WINDOW`，导致每次 `node_read` / `node_exec` 都会触发 Windows Terminal 弹黑框；命令非零退出时，Windows Terminal 默认 `closeOnExit: graceful` 还会让黑框一直留在桌面不消失（连 Win32 `CreateDesktopW` 隐藏桌面也会被 Windows Terminal 跨桌面 COM 拦截透出）。
   - 根治：同一处 `w32fd.c` 在检测到进程环境变量 `SSH_TEST_ENVIRONMENT=1` 时会显式为子进程追加 `CREATE_NO_WINDOW`（源码审计确认该变量不触碰任何认证、权限或密钥校验逻辑，仅附带 `/cygdrive/` 路径转换）。只需在守护进程启动 `sshd.exe` 时注入 `SSH_TEST_ENVIRONMENT=1`，并在 `node_agent.py` 执行业务命令前 `env.pop("SSH_TEST_ENVIRONMENT", None)` 防止透传，即可实现全链路 0 弹窗。
6. **Windows `authorized_keys` 引号剥离与 BOM**：
   - `command="\"py\" \"agent.py\" --config \"agent.json\""` 经 `cmd.exe /c` 执行时容易触发首尾双引号剥离报错；端侧生成一个无空格路径的 `run-agent.cmd` 包装脚本，`authorized_keys` 只写 `restrict,command="<run-agent.cmd>"`。
   - Windows PowerShell 5.1 不支持 `?.` 运算符，且 `Set-Content -Encoding UTF8` 默认写 BOM：数据文件（`agent.json`、`sshd_config`、`authorized_keys`、`.cmd`）应写无 BOM UTF-8（同时 `node_agent.py` 用 `utf-8-sig` 兜底），而含中文的 `.ps1` 脚本本身反而必须保留 UTF-8 BOM 才能被 PS 5.1 正确解析。
7. **Windows 管理员创建私钥属主导致 `UNPROTECTED PRIVATE KEY FILE`**：管理员权限下新建的文件默认属主为 `BUILTIN\Administrators`，非提权运行的 `ssh.exe` / `sshd.exe` 校验 `owner_sid` 时会把当前用户的 ACL 当作 `other` 拒绝加载；需对私钥执行 `icacls /reset` → `/setowner "<DOMAIN\USER>"` → `/inheritance:r /grant:r "<DOMAIN\USER>:(F)"`。
8. **Windows 中文乱码与路径大小写安全绕过**：
   - `node_exec` 调用 PowerShell 默认输出系统 OEM（GBK），在命令前加 `try { $OutputEncoding = [Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = $OutputEncoding } catch {};` 并设 `PYTHONUTF8=1`；`rg` 子进程必须显式传 `encoding="utf-8"` 且 `--glob` 路径把 `\` 转为 `/`。
   - `deny_paths` / `readonly_paths` 校验必须经 `os.path.normcase` 归一化后再 `os.path.commonpath`，否则 Windows 上换个大小写就能绕过目录策略。
9. **Linux 用户态 `systemd --user` 单元依赖环导致开机离线**：`myai-sshd.service` 若写 `After=default.target`，会与 `default.target` 形成 ordering cycle，systemd 开机时会删除 `myai-tunnel.service` 的启动任务，导致隧道离线、云端 `node_exec` 报 `Connection closed`；用户态 manager 也不存在 `network-online.target`，不要依赖它。正确写法：`myai-sshd.service` 不写 `After=default.target`，`myai-tunnel.service` 仅写 `After=myai-sshd.service`（rpi5 与 linux-mk8 均踩中）。排查看 `systemctl --user status myai-sshd myai-tunnel` 是否有 ordering cycle，以及 `ss -ltnp | grep 22022` 是否在监听。

---

## 五、端到端验收标准

接入完一台新机器后，不要只看脚本退出码为 0，按以下 4 项验收：

1. **云端策略生效**：`sshd -T -C user=<tunnel_user>` 确认 `allowstreamlocalforwarding remote`、`streamlocalbindunlink yes`、`permitopen none`、`permitty no`。
2. **端侧常驻健康**：`127.0.0.1:22022` 处于 `LISTEN`，隧道进程在脱离当前终端后仍存活；Windows 下额外确认桌面 0 控制台弹窗。
3. **云端自动发现与真实探活**：执行 `python3 node_hub.py --list --probe`，目标节点返回 `"online": true` 且 `info` 字段完整（无 `probe_error`）。
4. **真实读写与边界验证**：跑一次含中文内容的 `read` 与 `exec`，确认输出无乱码、执行身份为普通用户（非 root / 非管理员），且触发 `deny_paths` / `readonly_paths` 时被正确拦截。
