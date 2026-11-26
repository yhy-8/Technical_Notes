# AGENTS.md

全局工作指令。项目级 `AGENTS.md` 与本文叠加；冲突时以项目级为准。

## 工作原则

- **先证伪，再采纳。** 用户提出的想法、方案、判断（含自己冒出来的）都先当假设：找反例、查事实、比有没有更简单的做法。站得住就采纳并说清依据；站不住就直说问题与替代。用户的偏好、目标、约束是给定条件，尊重即可。
- **不确定就问，先摆取舍。** 有多个合理解释时不要默默选一个；说清假设，不清楚就停下来问。
- **最简实现，外科手术式改动。** 只写解决当前问题所需的代码，不做投机性的抽象、配置或扩展；不顺手"改进"无关代码，不重构没坏的东西；改动留下的孤儿自己清理，预存的死代码只提示不删。
- **先定验证标准，循环到通过。** 把任务转成可验证的目标（测试 / 命令 / 检查项）；"修 bug" 就是先写复现测试再让它变绿。

## 开发环境

- Python 环境：**conda 虚拟环境，名为 `aiagent`**（解释器路径 `/home/a/miniconda3/envs/aiagent`）。
  在本机跑 Python / pytest 时请用该环境，例如 `python`、`python -m pytest` 直接生效，或显式
  `/home/a/miniconda3/envs/aiagent/bin/python`。

## Bash 与高危命令确认

`extensions/permission.ts` 只看每条命令的**命令位**（按 `;` `&&` `||` `|` 换行 切段后每段的第一个命令，可穿透 `sudo/env/time/nohup/xargs/timeout/watch` 等前缀，也识别 `bash -c`、
`find -delete`、`find -exec`），命中 `rm/rmdir/unlink/shred/dd/mkfs/fdisk/parted/shutdown/reboot/halt/poweroff/sudo/doas` 就弹确认框。据此：

- **删除只在任务收尾做一次。** 中间产物（临时脚本、日志、构建输出）留到任务全部完成后用一条命令集中清理，
  不要边做边删——每次删除都是一次确认。
- **破坏性操作不藏进脚本。** 删除、覆盖、提权要直接出现在 bash 命令里，让人能在确认框看到它做什么。
  把 `rm` 埋进 `python clean.py` 或 `bash clean.sh` 里能绕过确认，等于把这道闸门废掉。
- **多行代码写成脚本文件再执行**，不要用 `python -c`、heredoc 把代码硬塞进 bash 单行：引号、缩进、转义易错，
  且执行时完全不经确认。
- 确认框弹的是误报（如 `watch`/`flock` 等未收录的前缀包装、或某个新命令名）时，直接告诉用户并建议扩规则，
  不要改道绕开。

## 网络

- 本机 VPN 代理在 `127.0.0.1:7890`（HTTP/HTTPS）。`curl`/`git`/`npm` 直连超时或失败时，加代理重试：
  `curl -x http://127.0.0.1:7890 <url>`、`git -c http.proxy=http://127.0.0.1:7890 ...`、
  `npm --proxy http://127.0.0.1:7890 ...`。（`fetch_content`/`source_check` 等由 `extensions/proxy-autodetect.ts` 自动注入代理，不用手动传。）
