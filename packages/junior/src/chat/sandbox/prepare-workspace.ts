import type { WorkspaceFinalize } from "@sentry/junior-plugin-api";
import { allowWorkspaceEnvrc } from "@/chat/sandbox/direnv";
import {
  SANDBOX_REPOS_ROOT,
  SANDBOX_WORKSPACE_ROOT,
} from "@/chat/sandbox/paths";
import type { SandboxSession } from "@/chat/sandbox/workspace";
import type { Workspace } from "@/chat/sandbox/workspaces/types";

const WORKSPACE_SETUP_FAILURE_OUTPUT_MAX_CHARS = 7_000;
const WORKSPACE_SETUP_FAILURE_TRUNCATION_MARKER =
  "[earlier setup output truncated]\n";
const WORKSPACE_SETUP_NODE_OPTIONS = "--max-old-space-size=4096";

interface PrepareWorkspaceParams {
  sandbox: SandboxSession;
  workspace: Workspace;
  signal?: AbortSignal | undefined;
  applyNetworkPolicy(sandbox: SandboxSession): Promise<unknown>;
  prepareRepositories?(
    sandbox: SandboxSession,
    workspace: Workspace,
    signal?: AbortSignal,
  ): Promise<WorkspaceFinalize | void>;
  removeCredentialRoute: boolean;
}

export async function prepareWorkspaceRepositories(
  params: PrepareWorkspaceParams,
): Promise<void> {
  const { sandbox, workspace, signal } = params;
  signal?.throwIfAborted();
  await params.applyNetworkPolicy(sandbox);
  const finalize = await params.prepareRepositories?.(
    sandbox,
    workspace,
    signal,
  );
  if (params.removeCredentialRoute) {
    await sandbox.update({ networkPolicy: "allow-all" });
  }
  await finalize?.();
  await allowWorkspaceEnvrc(sandbox, workspace, signal);
}

export function workspaceSetupFailureDetail(input: {
  exitCode: number;
  stdout: string;
  stderr: string;
}): string {
  const output = [
    input.stdout.trim() ? `stdout:\n${input.stdout.trim()}` : "",
    input.stderr.trim() ? `stderr:\n${input.stderr.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  if (!output) return `exit ${input.exitCode}`;
  if (output.length <= WORKSPACE_SETUP_FAILURE_OUTPUT_MAX_CHARS) return output;

  const keptChars =
    WORKSPACE_SETUP_FAILURE_OUTPUT_MAX_CHARS -
    WORKSPACE_SETUP_FAILURE_TRUNCATION_MARKER.length;
  return `${WORKSPACE_SETUP_FAILURE_TRUNCATION_MARKER}${output.slice(-keptChars)}`;
}

function workspaceSetupEnv(): Record<string, string> {
  return {
    JUNIOR_REPOS_ROOT: SANDBOX_REPOS_ROOT,
    JUNIOR_WORKSPACE_ROOT: SANDBOX_WORKSPACE_ROOT,
    NODE_OPTIONS: WORKSPACE_SETUP_NODE_OPTIONS,
  };
}

export function workspaceSetupCommand(workspace: Workspace) {
  return {
    cmd: "bash",
    args: ["-euo", "pipefail", "-c", workspace.setupScript],
    cwd: SANDBOX_WORKSPACE_ROOT,
    env: workspaceSetupEnv(),
  };
}

export function workspaceSnapshotSetupCommand(
  workspace: Workspace,
  buildId: string,
) {
  const stateRoot = `/tmp/junior-snapshot-build-${buildId}`;
  const wrapper = [
    `mkdir -p "${stateRoot}"`,
    `exec 9>"${stateRoot}/lock"`,
    "flock 9",
    `if test -f "${stateRoot}/exit"; then exit "$(cat "${stateRoot}/exit")"; fi`,
    "set +e",
    'bash -euo pipefail -c "$1"',
    "status=$?",
    `printf '%s\\n' "$status" > "${stateRoot}/exit"`,
    'exit "$status"',
  ].join("\n");
  return {
    cmd: "bash",
    args: [
      "-euo",
      "pipefail",
      "-c",
      wrapper,
      "junior-setup",
      workspace.setupScript,
    ],
    cwd: SANDBOX_WORKSPACE_ROOT,
    env: workspaceSetupEnv(),
  };
}

export async function prepareWorkspaceSnapshot(
  params: PrepareWorkspaceParams,
): Promise<void> {
  const { sandbox, workspace, signal } = params;
  await prepareWorkspaceRepositories(params);
  if (!workspace.setupScript.trim()) return;
  const result = await sandbox.runCommand({
    ...workspaceSetupCommand(workspace),
    signal,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `Workspace setup failed: ${workspaceSetupFailureDetail(result)}`,
    );
  }
}
