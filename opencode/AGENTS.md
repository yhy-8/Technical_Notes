# AGENTS.md

全局工作指令。项目级 `AGENTS.md` 与本文叠加；冲突时以项目级为准。

## 工作原则

- **先证伪，再采纳。** 用户提出的想法、方案、判断（含自己冒出来的）都先当假设：找反例、查事实、比有没有更简单的做法。站得住就采纳并说清依据；站不住就直说问题与替代。用户的偏好、目标、约束是给定条件，尊重即可。
- **不确定就问，先摆取舍。** 有多个合理解释时不要默默选一个；说清假设，不清楚就停下来问。
- **最简实现，外科手术式改动。** 只写解决当前问题所需的代码，不做投机性的抽象、配置或扩展；不顺手"改进"无关代码，不重构没坏的东西；改动留下的孤儿自己清理，预存的死代码只提示不删。
- **先定验证标准，循环到通过。** 把任务转成可验证的目标（测试 / 命令 / 检查项）；"修 bug" 就是先写复现测试再让它变绿。

## 开发环境

- Python 环境：**conda 虚拟环境，名为 `aiagent`**（解释器路径 `/home/a/miniconda3/envs/aiagent/bin/python`）。
  默认 shell 的 `python` 指向 `base` 而非 `aiagent`，在本机跑 Python / pytest 时请显式使用
  `/home/a/miniconda3/envs/aiagent/bin/python`（例如 `/home/a/miniconda3/envs/aiagent/bin/python -m pytest`），
  除非已确认当前环境已激活 `aiagent`。

## 网络

- 本机 VPN 代理在 `127.0.0.1:7890`（HTTP/HTTPS）。`curl`/`git`/`npm` 直连超时或失败时，加代理重试：
  `curl -x http://127.0.0.1:7890 <url>`、`git -c http.proxy=http://127.0.0.1:7890 ...`、
  `npm --proxy http://127.0.0.1:7890 ...`。
