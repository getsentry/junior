import type { SandboxSession } from "@/chat/sandbox/workspace";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";

const WORK_STATE_TIMEOUT_MS = 10_000;

const WORK_STATE_SCRIPT = `
git() { command git -c safe.directory="*" "$@"; }
repos=0 dirty=0 unpushed=0
for dir in "$1"/repos/*/; do
  git -C "$dir" rev-parse --git-dir >/dev/null 2>&1 || continue
  repos=$((repos + 1))
  [ -n "$(git -C "$dir" status --porcelain 2>/dev/null | head -n 1)" ] && dirty=$((dirty + 1))
  if git -C "$dir" rev-parse --verify --quiet HEAD >/dev/null; then
    [ -z "$(git -C "$dir" branch -r --contains HEAD 2>/dev/null | head -n 1)" ] && unpushed=$((unpushed + 1))
  fi
done
echo "$repos $dirty $unpushed"
`;

export type SandboxWorkState = "none" | "clean" | "dirty" | "unknown";

export interface SandboxWorkStateReport {
  state: SandboxWorkState;
  repos: number;
  dirtyRepos: number;
  unpushedRepos: number;
}

export async function readSandboxWorkState(
  session: Pick<SandboxSession, "runCommand">,
): Promise<SandboxWorkStateReport> {
  const result = await session.runCommand({
    cmd: "sh",
    args: ["-c", WORK_STATE_SCRIPT, "sh", SANDBOX_WORKSPACE_ROOT],
    timeoutMs: WORK_STATE_TIMEOUT_MS,
  });
  const counts = /^(\d+) (\d+) (\d+)$/.exec(result.stdout.trim());
  if (result.exitCode !== 0 || !counts) {
    return { state: "unknown", repos: 0, dirtyRepos: 0, unpushedRepos: 0 };
  }
  const [repos, dirtyRepos, unpushedRepos] = counts.slice(1).map(Number);
  if (
    repos === undefined ||
    dirtyRepos === undefined ||
    unpushedRepos === undefined
  ) {
    return { state: "unknown", repos: 0, dirtyRepos: 0, unpushedRepos: 0 };
  }
  const state: SandboxWorkState =
    repos === 0 ? "none" : dirtyRepos + unpushedRepos > 0 ? "dirty" : "clean";
  return { state, repos, dirtyRepos, unpushedRepos };
}
