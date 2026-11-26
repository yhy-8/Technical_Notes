import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// 高危命令：只在"命令位"判定，不做全文子串匹配。这样 `docker run --rm`、`npm rm pkg`、
// `grep 'rm '`、`pip install dd-trace` 之类的误报不会触发确认框，而 `rm -rf x`、`find . -delete`、
// `bash -c 'rm x'` 仍然会。
const DANGEROUS = new Set([
  "rm",
  "rmdir",
  "unlink",
  "shred",
  "dd",
  "fdisk",
  "parted",
  "shutdown",
  "reboot",
  "halt",
  "poweroff",
  "sudo",
  "doas",
]);

// 出现在命令位、但不改变"真正被执行的是谁"的前缀，跳过它们继续往后找命令名。
const WRAPPERS = new Set([
  "env",
  "time",
  "nohup",
  "command",
  "exec",
  "builtin",
  "nice",
  "ionice",
  "stdbuf",
  "timeout",
  "watch",
  "setsid",
  "xargs",
]);

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const REDIRECT = /^\d*(?:>>?|<<?)/;

/** 命令名去掉路径前缀和包裹引号，如 /bin/rm -> rm、"rm" -> rm、mkfs.ext4 -> mkfs.ext4 */
function commandName(token: string): string {
  const cleaned = token.replace(/^[({]+/, "");
  const base = cleaned.split("/").pop() ?? cleaned;
  return base.replace(/^["'`]+|["'`,;\\)]+$/g, "");
}

function isDangerousName(name: string): boolean {
  return DANGEROUS.has(name) || name.startsWith("mkfs.") || name === "mkfs";
}

/** 跳过 wrapper 自己的参数（-n1、-u root、10s 之类） */
function skipWrapperArgs(tokens: string[], i: number): number {
  while (i < tokens.length) {
    const t = tokens[i];
    if (t.startsWith("-") || /^\d+[smhd]?$/.test(t) || ASSIGNMENT.test(t) || REDIRECT.test(t)) {
      i++;
      continue;
    }
    break;
  }
  return i;
}

/** 按 ; && || | & 换行 和命令替换切段，逐段只看命令位 */
export function scanCommand(command: string, depth = 0): string[] {
  const hits: string[] = [];
  if (depth > 3) return hits;

  for (const segment of command.split(/\n|&&|\|\||[;|&]|\$\(|`/)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    let i = 0;

    // 跳过前置的 FOO=bar、>log 以及行首括号
    while (i < tokens.length && (ASSIGNMENT.test(tokens[i]) || REDIRECT.test(tokens[i]))) i++;

    while (i < tokens.length) {
      const name = commandName(tokens[i]);
      if (isDangerousName(name)) hits.push(name);

      const isWrapper = WRAPPERS.has(name) || isDangerousName(name);
      if (!isWrapper) {
        // 非 wrapper 且非高危：命令名已确定，后面的都是参数，不再扫描
        if (SHELLS.has(name)) {
          const dashC = tokens.findIndex((t, idx) => idx > i && t === "-c");
          if (dashC !== -1) {
            hits.push(...scanCommand(tokens.slice(dashC + 1).join(" "), depth + 1));
          }
        }
        if (name === "find") {
          const rest = tokens.slice(i + 1);
          if (rest.includes("-delete")) hits.push("find -delete");
          for (const flag of ["-exec", "-execdir", "-ok", "-okdir"]) {
            const at = rest.indexOf(flag);
            if (at !== -1 && rest[at + 1] && isDangerousName(commandName(rest[at + 1]))) {
              hits.push(commandName(rest[at + 1]));
            }
          }
        }
        break;
      }
      i = skipWrapperArgs(tokens, i + 1);
    }
  }
  return hits;
}

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return;

    const command = event.input.command ?? "";
    const hits = scanCommand(command);
    if (hits.length === 0) return;

    const ok = await ctx.ui.confirm(
      `⚠️ 高危 Bash 命令（${[...new Set(hits)].join(", ")}）`,
      command,
    );

    if (!ok) {
      return { block: true, reason: "用户拒绝了高危命令" };
    }
  });
}
