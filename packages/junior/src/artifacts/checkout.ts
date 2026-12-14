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

// Git steps act for the Actor, so their commits carry the plugins' git
// identity. Repository scripts, such as `pnpm install`, get no plugin env.
type Checkout = Pick<ArtifactToolArgs, "runActorCommand" | "workspace">;
type RunCommand = ArtifactToolArgs["runActorCommand"];

/** The end of a command's output, where its error is. */
export function logTail(result: SandboxCommandResult): string {
  return `${result.stdout}\n${result.stderr}`.trim().slice(-MAX_LOG_CHARS);
}

/** A step of the artifact tools that can take long, with its own span. */
export type ArtifactStep =
  | "build"
  | "check"
  | "clone"
  | "commit"
  | "draft"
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
  run: RunCommand,
  step: ArtifactStep,
  input: SandboxCommandInput,
): Promise<SandboxCommandResult> {
  return await withSpan(
    "artifact.step",
    "artifact.step",
    {},
    async (setSpanAttributes) => {
      const result = await run(input);
      setSpanAttributes({ "process.exit.code": result.exitCode });
      return result;
    },
    { "app.artifact.step": step },
  );
}

function git(
  checkout: Checkout,
  cwd: string,
  args: string[],
  timeoutMs = GIT_TIMEOUT_MS,
) {
  return checkout.runActorCommand({ args, cmd: "git", cwd, timeoutMs });
}

function gitStep(
  checkout: Checkout,
  step: ArtifactStep,
  cwd: string,
  args: string[],
  timeoutMs = GIT_TIMEOUT_MS,
) {
  return runArtifactStep(checkout.runActorCommand, step, {
    args,
    cmd: "git",
    cwd,
    timeoutMs,
  });
}

// The ref on origin that holds an artifact's unpublished draft.
function artifactDraftRef(slug: string): string {
  return `refs/drafts/${slug}`;
}

// The checkout's copy of the draft on origin that it last saved or saw.
function draftTrackingRef(slug: string): string {
  return `refs/remotes/origin/drafts/${slug}`;
}

/** Whether the checkout has changes that are not committed. */
export async function hasUncommittedChanges(
  checkout: Checkout,
  cwd: string,
): Promise<boolean> {
  const status = await git(checkout, cwd, ["status", "--porcelain"]);
  return status.exitCode !== 0 || status.stdout.trim() !== "";
}

/** The checked-out branch, or an empty string when HEAD is detached. */
export async function currentBranch(
  checkout: Checkout,
  cwd: string,
): Promise<string> {
  const head = await git(checkout, cwd, ["branch", "--show-current"]);
  return head.stdout.trim();
}

/**
 * Fetch origin, and return the remote-tracking ref of its default branch.
 * A clone can be shallow and track only the default branch, so this deepens
 * it for merges and fetches `branch` by name when given.
 */
async function fetchOrigin(checkout: Checkout, cwd: string, branch?: string) {
  const shallow = await git(checkout, cwd, [
    "rev-parse",
    "--is-shallow-repository",
  ]);
  const fetched = await gitStep(checkout, "fetch", cwd, [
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
    const fetchedBranch = await gitStep(checkout, "fetch", cwd, [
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
    git(checkout, cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  let head = await readHead();
  if (head.exitCode !== 0) {
    // A clone made without a checkout has no origin/HEAD yet.
    await git(checkout, cwd, ["remote", "set-head", "origin", "--auto"]);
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
  checkout: Checkout,
  cwd: string,
  slug: string,
): Promise<void> {
  const base = await fetchOrigin(checkout, cwd);
  const branch = artifactBranch(slug);
  const created = await git(checkout, cwd, [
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
  checkout: Checkout,
  cwd: string,
  ref: string,
  branch: string,
): Promise<"merged" | "up_to_date"> {
  const head = await git(checkout, cwd, ["rev-parse", "HEAD"]);
  const merged = await gitStep(checkout, "merge", cwd, [
    "merge",
    "--no-edit",
    ref,
  ]);
  if (merged.exitCode === 0) {
    const after = await git(checkout, cwd, ["rev-parse", "HEAD"]);
    return after.stdout === head.stdout ? "up_to_date" : "merged";
  }
  const unmerged = await git(checkout, cwd, [
    "diff",
    "--name-only",
    "--diff-filter=U",
  ]);
  await git(checkout, cwd, ["merge", "--abort"]);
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
 * branch must never need a force push. `applyDraft` then adds a draft that
 * the checkout has not seen as uncommitted changes. Throws a repairable
 * error when the checkout has changes on another branch.
 */
export async function updateArtifactBranch(
  checkout: Checkout,
  cwd: string,
  slug: string,
  options: { applyDraft?: boolean } = {},
): Promise<void> {
  const branch = artifactBranch(slug);
  const current = await currentBranch(checkout, cwd);
  if (await hasUncommittedChanges(checkout, cwd)) {
    if (current === branch) return;
    throw new ToolInputError(
      `${cwd} has uncommitted changes on ${current || "a detached HEAD"}. Commit or stash them, then call this tool again.`,
      { reason: "artifact_checkout_dirty" },
    );
  }
  const base = await fetchOrigin(checkout, cwd, branch);
  const seen = options.applyDraft
    ? await readDraftTrackingRef(checkout, cwd, slug)
    : undefined;
  const draft = options.applyDraft
    ? await fetchDraft(checkout, cwd, slug, seen)
    : undefined;
  await checkOutAndMerge(checkout, cwd, { base, branch, current, draft });
  if (!draft) return;
  await applyDraft(checkout, cwd, slug, draft);
  // Only now is the draft seen, so a call that stops before tries it again.
  await git(checkout, cwd, ["update-ref", draftTrackingRef(slug), draft]);
}

async function checkOutAndMerge(
  checkout: Checkout,
  cwd: string,
  {
    base,
    branch,
    current,
    draft,
  }: { base: string; branch: string; current: string; draft?: string },
): Promise<void> {
  const hasRef = async (ref: string) =>
    (await git(checkout, cwd, ["rev-parse", "--verify", "--quiet", ref]))
      .exitCode === 0;
  const pushed = await hasRef(`refs/remotes/origin/${branch}`);
  if (current !== branch) {
    const local = await hasRef(`refs/heads/${branch}`);
    // A new artifact's branch is only in its draft until its first publish.
    const start = pushed
      ? `refs/remotes/origin/${branch}`
      : draft && `${draft}^`;
    const create = ["switch", "--quiet", "--no-track", "--create", branch];
    const switchArgs = local
      ? ["switch", "--quiet", branch]
      : start && [...create, start];
    if (!switchArgs) {
      throw new ToolInputError(
        `${branch} is neither in ${cwd} nor on origin, and has no draft. Check that the slug is right.`,
        { reason: "artifact_branch_missing" },
      );
    }
    const switched = await git(checkout, cwd, switchArgs);
    if (switched.exitCode !== 0) {
      throw new ToolInputError(
        `Could not check out ${branch} in ${cwd}.\n${logTail(switched)}`,
        { reason: "artifact_branch_failed" },
      );
    }
  }
  if (pushed) {
    await merge(checkout, cwd, `origin/${branch}`, branch);
  }
  // How often a tool call brings in framework changes from main.
  setSpanAttributes({
    "app.artifact.default_branch_merge": await merge(
      checkout,
      cwd,
      base,
      branch,
    ),
  });
}

/** Install the checkout's dependencies, as its lockfile pins them. */
export async function installDependencies(
  checkout: Checkout,
  cwd: string,
): Promise<void> {
  const installed = await runArtifactStep(
    (input) => checkout.workspace.runCommand(input),
    "install",
    {
      args: ["install", "--frozen-lockfile"],
      cmd: "pnpm",
      cwd,
      timeoutMs: LONG_COMMAND_TIMEOUT_MS,
    },
  );
  if (installed.exitCode !== 0) {
    throw new ToolInputError(
      `pnpm install failed in ${cwd}. After a dependency change, run \`pnpm install\` and commit pnpm-lock.yaml, then call this tool again.\n${logTail(installed)}`,
      { reason: "artifact_install_failed" },
    );
  }
}

/** Commit every change in the checkout, when it has any. */
export async function commitChanges(
  checkout: Checkout,
  cwd: string,
  message: string,
): Promise<void> {
  if (!(await hasUncommittedChanges(checkout, cwd))) return;
  const added = await git(checkout, cwd, ["add", "--all"]);
  // The repository's commit hook checks the staged files.
  const committed =
    added.exitCode === 0
      ? await gitStep(
          checkout,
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
  checkout: Checkout,
  cwd: string,
  slug: string,
): Promise<void> {
  const branch = artifactBranch(slug);
  const pushed = await gitStep(
    checkout,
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

async function readDraftTrackingRef(
  checkout: Checkout,
  cwd: string,
  slug: string,
): Promise<string | undefined> {
  const read = await git(checkout, cwd, [
    "rev-parse",
    "--verify",
    "--quiet",
    draftTrackingRef(slug),
  ]);
  return read.exitCode === 0 ? read.stdout.trim() : undefined;
}

// Fetch the artifact's draft from origin. Returns its commit when it is not
// `seen`, the draft that this checkout last saved, applied, or published.
async function fetchDraft(
  checkout: Checkout,
  cwd: string,
  slug: string,
  seen: string | undefined,
): Promise<string | undefined> {
  const fetched = await gitStep(checkout, "fetch", cwd, [
    "fetch",
    "--quiet",
    "origin",
    artifactDraftRef(slug),
  ]);
  if (fetched.exitCode !== 0) {
    if (fetched.stderr.includes("couldn't find remote ref")) return undefined;
    throw new ToolInputError(
      `git fetch of the draft of ${slug} failed in ${cwd}. Call this tool again.\n${logTail(fetched)}`,
      { reason: "artifact_fetch_failed" },
    );
  }
  const draft = (
    await git(checkout, cwd, ["rev-parse", "FETCH_HEAD"])
  ).stdout.trim();
  return draft !== seen ? draft : undefined;
}

async function applyDraft(
  checkout: Checkout,
  cwd: string,
  slug: string,
  draft: string,
): Promise<void> {
  const applied = await git(checkout, cwd, [
    "cherry-pick",
    "--no-commit",
    draft,
  ]);
  if (applied.exitCode === 0) {
    await git(checkout, cwd, ["reset", "--quiet"]);
    return;
  }
  const unmerged = await git(checkout, cwd, [
    "diff",
    "--name-only",
    "--diff-filter=U",
  ]);
  await git(checkout, cwd, ["cherry-pick", "--abort"]);
  const conflicts = unmerged.stdout.trim();
  throw new ToolInputError(
    conflicts
      ? `The unpublished draft of ${slug} conflicts with its branch in:\n${conflicts}\nRun \`git cherry-pick --no-commit ${draft}\` in ${cwd}, resolve the conflicts so both sides stay, run \`git reset\`, and call this tool again.`
      : `Applying the unpublished draft of ${slug} failed in ${cwd}.\n${logTail(applied)}`,
    { reason: "artifact_draft_conflict" },
  );
}

/**
 * Delete the draft that this checkout saved or applied, after a publish
 * that includes it. A newer draft from another checkout stays. Returns the
 * draft that the publish took in, or undefined when the checkout had none.
 */
export async function deleteArtifactDraft(
  checkout: Checkout,
  cwd: string,
  slug: string,
): Promise<string | undefined> {
  const seen = await readDraftTrackingRef(checkout, cwd, slug);
  if (!seen) return undefined;
  const ref = artifactDraftRef(slug);
  // Like the draft's save, the delete skips the push hook.
  await gitStep(checkout, "push", cwd, [
    "push",
    "--quiet",
    "--no-verify",
    `--force-with-lease=${ref}:${seen}`,
    "origin",
    `:${ref}`,
  ]);
  await git(checkout, cwd, ["update-ref", "-d", draftTrackingRef(slug)]);
  return seen;
}

/**
 * Save the checkout's uncommitted changes, untracked files too, as a commit
 * on HEAD that origin keeps as the artifact's draft. The index and branch
 * stay as they are. Returns the draft, or undefined when nothing changed
 * since the last save. Throws when the push fails.
 */
export async function saveArtifactDraft(
  checkout: Checkout,
  cwd: string,
  slug: string,
): Promise<string | undefined> {
  // The checkout can be gone, or on another artifact's branch.
  if ((await currentBranch(checkout, cwd)) !== artifactBranch(slug)) {
    return undefined;
  }
  const status = await git(checkout, cwd, ["status", "--porcelain"]);
  if (status.exitCode !== 0 || !status.stdout.trim()) return undefined;
  const indexPath = (
    await git(checkout, cwd, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    ])
  ).stdout.trim();
  const draftIndex = `${indexPath}.draft`;
  // A copy of the index, so `git add` rehashes only the changed files.
  await checkout.workspace.runCommand({
    args: [indexPath, draftIndex],
    cmd: "cp",
    cwd,
    timeoutMs: GIT_TIMEOUT_MS,
  });
  const inDraftIndex = (args: string[]) =>
    checkout.runActorCommand({
      args,
      cmd: "git",
      cwd,
      env: { GIT_INDEX_FILE: draftIndex },
      timeoutMs: GIT_TIMEOUT_MS,
    });
  let written: SandboxCommandResult;
  try {
    const added = await inDraftIndex(["add", "--all"]);
    written = added.exitCode === 0 ? await inDraftIndex(["write-tree"]) : added;
  } finally {
    await checkout.workspace.runCommand({
      args: ["-f", draftIndex],
      cmd: "rm",
      cwd,
      timeoutMs: GIT_TIMEOUT_MS,
    });
  }
  if (written.exitCode !== 0) {
    throw new Error(`Writing the draft's tree failed: ${logTail(written)}`);
  }
  const tree = written.stdout.trim();
  const saved = await readDraftTrackingRef(checkout, cwd, slug);
  if (saved) {
    const savedTree = await git(checkout, cwd, [
      "rev-parse",
      `${saved}^{tree}`,
    ]);
    if (savedTree.stdout.trim() === tree) return undefined;
  }
  const committed = await git(checkout, cwd, [
    "commit-tree",
    tree,
    "-p",
    "HEAD",
    "-m",
    `Draft of ${slug}`,
  ]);
  if (committed.exitCode !== 0) {
    throw new Error(`git commit-tree failed: ${logTail(committed)}`);
  }
  const draft = committed.stdout.trim();
  const ref = artifactDraftRef(slug);
  // A draft may not build yet, so its push skips the publish checks. The
  // lease fails when another checkout saved a newer draft.
  const push = (expected: string) =>
    gitStep(checkout, "draft", cwd, [
      "push",
      "--quiet",
      "--no-verify",
      `--force-with-lease=${ref}:${expected}`,
      "origin",
      `${draft}:${ref}`,
    ]);
  let pushed = await push(saved ?? "");
  if (pushed.exitCode !== 0) {
    // A call that stopped after its push left the tracking ref behind.
    // Origin's draft is still this checkout's when it has the commit.
    const remote = await git(checkout, cwd, ["ls-remote", "origin", ref]);
    const current = remote.stdout.split(/\s/, 1)[0] ?? "";
    const known =
      !current ||
      (await git(checkout, cwd, ["cat-file", "-e", `${current}^{commit}`]))
        .exitCode === 0;
    if (remote.exitCode === 0 && known && current !== (saved ?? "")) {
      pushed = await push(current);
    }
  }
  if (pushed.exitCode !== 0) {
    throw new Error(`git push of the draft failed: ${logTail(pushed)}`);
  }
  await git(checkout, cwd, ["update-ref", draftTrackingRef(slug), draft]);
  return draft;
}
