import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";
import type { SandboxSession } from "@/chat/sandbox/workspace";
import { workspaceRepoCheckoutPath } from "@/workspaces/checkout-path";
import type { Workspace } from "@/workspaces/types";

const LOAD_DIRENV_ON_CD = `if command -v direnv >/dev/null; then
  __junior_direnv() { eval "$(direnv export bash)" || :; }
  cd() { builtin cd "$@" && __junior_direnv; }
  __junior_direnv
fi`;

const ALLOW_ENVRC = `set -eu
config="$HOME/.config/direnv"
for repo in "$@"; do
  [ -f "$repo/.envrc" ] || continue
  if [ ! -e "$config/direnv.toml" ]; then
    mkdir -p "$config"
    printf '[global]\\nlog_filter = "^$"\\n' >"$config/direnv.toml"
  fi
  direnv allow "$repo/.envrc"
done`;

export function withDirenv(command: string): string {
  return `${LOAD_DIRENV_ON_CD}\n${command}`;
}

export async function allowWorkspaceEnvrc(
  sandbox: Pick<SandboxSession, "runCommand">,
  workspace: Pick<Workspace, "repos">,
  signal?: AbortSignal,
): Promise<void> {
  if (workspace.repos.length === 0) return;
  const result = await sandbox.runCommand({
    cmd: "sh",
    args: [
      "-c",
      ALLOW_ENVRC,
      "junior-allow-envrc",
      ...workspace.repos.map((entry) => workspaceRepoCheckoutPath(entry.repo)),
    ],
    cwd: SANDBOX_WORKSPACE_ROOT,
    signal,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `Workspace .envrc setup failed: ${result.stderr.trim() || `exit ${result.exitCode}`}`,
    );
  }
}
