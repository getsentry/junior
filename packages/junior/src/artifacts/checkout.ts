/**
 * The git and pnpm steps that the artifact tools run in a checkout of the
 * artifacts repository, so the agent spends its Turn on the content.
 */
import { setSpanAttributes, withSpan } from "@/chat/logging";
import type {
  SandboxCommandInput,
  SandboxCommandResult,
} from "@/chat/sandbox/workspace";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  artifactBranch,
  GIT_TIMEOUT_MS,
  type ArtifactToolArgs,
} from "./tool-support";

/** Timeout of `pnpm install`, a commit with its hooks, or a push. */
export const LONG_COMMAND_TIMEOUT_MS = 5 * 60_000;
// Long logs keep their end, where the error is.
const MAX_LOG_CHARS = 4_000;

type Workspace = ArtifactToolArgs["workspace"];

/**
 * The workspace with the env that plugin hooks set for this tool call, such
 * as the git identity that commit hooks require, on every command.
 */
export function withCommandEnv(
  workspace: Workspace,
  env: Record<string, string> | undefined,
): Workspace {
  if (!env || Object.keys(env).length === 0) return workspace;
  return {
    ...workspace,
    runCommand: (input) =>
      workspace.runCommand({ ...input, env: { ...env, ...input.env } }),
  };
}

/** The end of a command's output, where its error is. */
export function logTail(result: SandboxCommandResult): string {
  return `${result.stdout}\n${result.stderr}`.trim().slice(-MAX_LOG_CHARS);
}

/** A step of the artifact tools that can take long, with its own span. */
export type ArtifactStep =
  | "build"
  | "check"
  | "commit"
  | "fetch"
  | "install"
  | "merge"
  | "push"
  | "scaffold";

/**
 * Run one step's command in a span, so a slow or failed tool call shows
 * which step it spent its time on.
 */
export async function runArtifactStep(
  workspace: Workspace,
  step: ArtifactStep,
  input: SandboxCommandInput,
): Promise<SandboxCommandResult> {
  return await withSpan(
    "artifact.step",
    "artifact.step",
    {},
    async (setSpanAttributes) => {
      const result = await workspace.runCommand(input);
      setSpanAttributes({ "process.exit.code": result.exitCode });
      return result;
    },
    { "app.artifact.step": step },
  );
}

function git(
  workspace: Workspace,
  cwd: string,
  args: string[],
  timeoutMs = GIT_TIMEOUT_MS,
) {
  return workspace.runCommand({ args, cmd: "git", cwd, timeoutMs });
}

function gitStep(
  workspace: Workspace,
  step: ArtifactStep,
  cwd: string,
  args: string[],
  timeoutMs = GIT_TIMEOUT_MS,
) {
  return runArtifactStep(workspace, step, {
    args,
    cmd: "git",
    cwd,
    timeoutMs,
  });
}

/** Whether the checkout has changes that are not committed. */
export async function hasUncommittedChanges(
  workspace: Workspace,
  cwd: string,
): Promise<boolean> {
  const status = await git(workspace, cwd, ["status", "--porcelain"]);
  return status.exitCode !== 0 || status.stdout.trim() !== "";
}

/** The checked-out branch, or an empty string when HEAD is detached. */
export async function currentBranch(
  workspace: Workspace,
  cwd: string,
): Promise<string> {
  const head = await git(workspace, cwd, ["branch", "--show-current"]);
  return head.stdout.trim();
}

/**
 * Fetch origin, and return the remote-tracking ref of its default branch.
 * A clone can be shallow and track only the default branch, so this deepens
 * it for merges and fetches `branch` by name when given.
 */
async function fetchOrigin(workspace: Workspace, cwd: string, branch?: string) {
  const shallow = await git(workspace, cwd, [
    "rev-parse",
    "--is-shallow-repository",
  ]);
  const fetched = await gitStep(workspace, "fetch", cwd, [
    "fetch",
    "--quiet",
    ...(shallow.stdout.trim() === "true" ? ["--unshallow"] : []),
    "origin",
  ]);
  if (fetched.exitCode !== 0) {
    throw new ToolInputError(
      `git fetch origin failed in ${cwd}. Call this tool again.\n${logTail(fetched)}`,
      { reason: "artifact_fetch_failed" },
    );
  }
  if (branch) {
    const fetchedBranch = await gitStep(workspace, "fetch", cwd, [
      "fetch",
      "--quiet",
      "origin",
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ]);
    // A branch that was never pushed is not on origin, which is no error.
    if (
      fetchedBranch.exitCode !== 0 &&
      !fetchedBranch.stderr.includes("couldn't find remote ref")
    ) {
      throw new ToolInputError(
        `git fetch of ${branch} failed in ${cwd}. Call this tool again.\n${logTail(fetchedBranch)}`,
        { reason: "artifact_fetch_failed" },
      );
    }
  }
  const readHead = () =>
    git(workspace, cwd, [
      "symbolic-ref",
      "--short",
      "refs/remotes/origin/HEAD",
    ]);
  let head = await readHead();
  if (head.exitCode !== 0) {
    // A clone made without a checkout has no origin/HEAD yet.
    await git(workspace, cwd, ["remote", "set-head", "origin", "--auto"]);
    head = await readHead();
  }
  if (head.exitCode !== 0) {
    throw new ToolInputError(
      `Could not find the default branch of origin in ${cwd}. Clone the artifacts repository again, and call this tool from there.`,
      { reason: "artifact_default_branch_missing" },
    );
  }
  return head.stdout.trim();
}

/** Branch the artifact from origin's default branch, and check it out. */
export async function createArtifactBranch(
  workspace: Workspace,
  cwd: string,
  slug: string,
): Promise<void> {
  const base = await fetchOrigin(workspace, cwd);
  const branch = artifactBranch(slug);
  const created = await git(workspace, cwd, [
    "switch",
    "--quiet",
    "--no-track",
    "--create",
    branch,
    base,
  ]);
  if (created.exitCode !== 0) {
    throw new ToolInputError(
      `Could not create ${branch} from ${base} in ${cwd}.\n${logTail(created)}`,
      { reason: "artifact_branch_failed" },
    );
  }
}

async function merge(
  workspace: Workspace,
  cwd: string,
  ref: string,
  branch: string,
): Promise<"merged" | "up_to_date"> {
  const head = await git(workspace, cwd, ["rev-parse", "HEAD"]);
  const merged = await gitStep(workspace, "merge", cwd, [
    "merge",
    "--no-edit",
    ref,
  ]);
  if (merged.exitCode === 0) {
    const after = await git(workspace, cwd, ["rev-parse", "HEAD"]);
    return after.stdout === head.stdout ? "up_to_date" : "merged";
  }
  const unmerged = await git(workspace, cwd, [
    "diff",
    "--name-only",
    "--diff-filter=U",
  ]);
  await git(workspace, cwd, ["merge", "--abort"]);
  const conflicts = unmerged.stdout.trim();
  throw new ToolInputError(
    conflicts
      ? `Merging ${ref} into ${branch} conflicts in:\n${conflicts}\nRun \`git merge ${ref}\` in ${cwd}, resolve the conflicts so both sides stay, commit, and call this tool again.`
      : `git merge ${ref} failed in ${cwd}.\n${logTail(merged)}`,
    {
      reason: conflicts ? "artifact_merge_conflict" : "artifact_merge_failed",
    },
  );
}

/**
 * Check out the artifact's branch, and merge into it the commits that others
 * pushed to it and the latest default branch. Merge, not rebase: a published
 * branch must never need a force push. Throws a repairable error when the
 * checkout has changes on another branch.
 */
export async function updateArtifactBranch(
  workspace: Workspace,
  cwd: string,
  slug: string,
): Promise<void> {
  const branch = artifactBranch(slug);
  const current = await currentBranch(workspace, cwd);
  if (await hasUncommittedChanges(workspace, cwd)) {
    if (current === branch) return;
    throw new ToolInputError(
      `${cwd} has uncommitted changes on ${current || "a detached HEAD"}. Commit or stash them, then call this tool again.`,
      { reason: "artifact_checkout_dirty" },
    );
  }
  const base = await fetchOrigin(workspace, cwd, branch);
  const hasRef = async (ref: string) =>
    (await git(workspace, cwd, ["rev-parse", "--verify", "--quiet", ref]))
      .exitCode === 0;
  const pushed = await hasRef(`refs/remotes/origin/${branch}`);
  if (current !== branch) {
    const local = await hasRef(`refs/heads/${branch}`);
    if (!local && !pushed) {
      throw new ToolInputError(
        `${branch} is neither in ${cwd} nor on origin. Check that the slug is right; an artifact that was never pushed is lost with its sandbox.`,
        { reason: "artifact_branch_missing" },
      );
    }
    const switched = await git(
      workspace,
      cwd,
      local
        ? ["switch", "--quiet", branch]
        : [
            "switch",
            "--quiet",
            "--no-track",
            "--create",
            branch,
            `refs/remotes/origin/${branch}`,
          ],
    );
    if (switched.exitCode !== 0) {
      throw new ToolInputError(
        `Could not check out ${branch} in ${cwd}.\n${logTail(switched)}`,
        { reason: "artifact_branch_failed" },
      );
    }
  }
  if (pushed) {
    await merge(workspace, cwd, `origin/${branch}`, branch);
  }
  // How often a tool call brings in framework changes from main.
  setSpanAttributes({
    "app.artifact.default_branch_merge": await merge(
      workspace,
      cwd,
      base,
      branch,
    ),
  });
}

/** Install the checkout's dependencies, as its lockfile pins them. */
export async function installDependencies(
  workspace: Workspace,
  cwd: string,
): Promise<void> {
  const installed = await runArtifactStep(workspace, "install", {
    args: ["install", "--frozen-lockfile"],
    cmd: "pnpm",
    cwd,
    timeoutMs: LONG_COMMAND_TIMEOUT_MS,
  });
  if (installed.exitCode !== 0) {
    throw new ToolInputError(
      `pnpm install failed in ${cwd}. After a dependency change, run \`pnpm install\` and commit pnpm-lock.yaml, then call this tool again.\n${logTail(installed)}`,
      { reason: "artifact_install_failed" },
    );
  }
}

/** Commit every change in the checkout, when it has any. */
export async function commitChanges(
  workspace: Workspace,
  cwd: string,
  message: string,
): Promise<void> {
  if (!(await hasUncommittedChanges(workspace, cwd))) return;
  const added = await git(workspace, cwd, ["add", "--all"]);
  // The repository's commit hook checks the staged files.
  const committed =
    added.exitCode === 0
      ? await gitStep(
          workspace,
          "commit",
          cwd,
          ["commit", "--quiet", "--message", message],
          LONG_COMMAND_TIMEOUT_MS,
        )
      : added;
  if (committed.exitCode !== 0) {
    throw new ToolInputError(
      `git commit failed in ${cwd}. Fix what it reports, then call this tool again.\n${logTail(committed)}`,
      { reason: "artifact_commit_failed" },
    );
  }
}

/** Push HEAD to the artifact's branch on origin, with the push hook. */
export async function pushArtifactBranch(
  workspace: Workspace,
  cwd: string,
  slug: string,
): Promise<void> {
  const branch = artifactBranch(slug);
  const pushed = await gitStep(
    workspace,
    "push",
    cwd,
    ["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`],
    LONG_COMMAND_TIMEOUT_MS,
  );
  if (pushed.exitCode !== 0) {
    throw new ToolInputError(
      `git push to ${branch} failed. Fix what it reports, then call this tool again.\n${logTail(pushed)}`,
      { reason: "artifact_push_failed" },
    );
  }
}
