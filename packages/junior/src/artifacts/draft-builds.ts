/**
 * Draft builds of artifacts. After a tool call that can change files, each
 * artifact checkout that the Thread previews in its sandbox builds with
 * `pnpm build:draft` when its files changed. Junior stores the build and
 * serves it at `<short tree>--<slug>.<artifact domain>` to the people who can
 * read the Thread, so the draft shows when no dev server runs.
 */
import { randomUUID } from "node:crypto";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import type { AgentSandbox } from "@/chat/agent/sandbox";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { logException, type SetSpanAttributes, withSpan } from "@/chat/logging";
import { SANDBOX_SCRATCH_ROOT } from "@/chat/sandbox/paths";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import { juniorArtifactPreviews } from "@/db/schema/artifacts";
import { readBuildOutput } from "./build-output";
import { runArtifactStep } from "./checkout";
import { commentsDashboardOrigin } from "./preview-server";
import { artifactToolConfig, GIT_TIMEOUT_MS } from "./tool-support";
import type { ArtifactManifest } from "./types";
import { uploadArtifactFiles } from "./upload";

const BUILD_TIMEOUT_MS = 2 * 60_000;
// Tool calls that can change an artifact checkout's files.
const EDIT_TOOLS = new Set([
  "bash",
  "createArtifact",
  "editFile",
  "openArtifactPreview",
  "publishArtifact",
  "writeFile",
]);
const DRAFT_BUILD_SCRIPT = "build:draft";
const packageScriptsSchema = z.object({
  scripts: z.record(z.string(), z.unknown()).optional(),
});

type DraftBuildApp = Pick<AppContext, "config" | "sql">;
type DraftBuildSandbox = Pick<AgentSandbox, "sandboxRef" | "workspace">;
type Workspace = Pick<SandboxWorkspace, "readFileToBuffer" | "runCommand">;

/**
 * `built`: stored and served. `unchanged`: the files match the stored
 * build. `unsupported`: the checkout has no `build:draft` script.
 * `build_failed`: the artifact does not build. `changed_during_build`: the
 * files changed while it ran. `superseded`: a later build was stored first.
 */
type DraftBuildOutcome =
  | "build_failed"
  | "built"
  | "changed_during_build"
  | "superseded"
  | "unchanged"
  | "unsupported";

/** The draft builds of one Thread's sandbox during one step of a Turn. */
export interface ArtifactDraftBuilds {
  /**
   * Build the previewed artifacts after a tool call that can change files,
   * without waiting. A call during a build runs one more build after it.
   */
  afterToolCall(toolName: string): void;
  /** Wait for the builds that started. */
  settle(): Promise<void>;
}

/** Start draft builds for the Thread's previews in `sandbox`. */
export function createArtifactDraftBuilds(
  app: DraftBuildApp,
  args: {
    sandbox: DraftBuildSandbox;
    storage: Pick<AttachmentStorage, "put">;
    threadId: string;
  },
): ArtifactDraftBuilds {
  const dashboardOrigin = commentsDashboardOrigin(app);
  if (!dashboardOrigin || !artifactToolConfig(app)) {
    return { afterToolCall() {}, async settle() {} };
  }
  let running: Promise<void> | undefined;
  let again = false;
  const run = async () => {
    do {
      again = false;
      try {
        // Each build reads the files after the calls before it.
        // oxlint-disable-next-line no-await-in-loop
        await buildThreadDrafts(app, { ...args, dashboardOrigin });
      } catch (error) {
        logException(error, "artifact.draft_build.failed", {
          "app.conversation.id": args.threadId,
        });
      }
    } while (again);
  };
  return {
    afterToolCall(toolName) {
      if (!EDIT_TOOLS.has(toolName)) return;
      if (running) {
        again = true;
        return;
      }
      running = run().finally(() => {
        running = undefined;
      });
    },
    async settle() {
      await running;
    },
  };
}

async function buildThreadDrafts(
  app: DraftBuildApp,
  args: {
    dashboardOrigin: string;
    sandbox: DraftBuildSandbox;
    storage: Pick<AttachmentStorage, "put">;
    threadId: string;
  },
): Promise<void> {
  const sandboxId = args.sandbox.sandboxRef()?.id;
  if (!sandboxId) return;
  const previews = await app.sql
    .db()
    .select({
      checkoutPath: juniorArtifactPreviews.checkoutPath,
      draftBuildManifest: juniorArtifactPreviews.draftBuildManifest,
      draftBuildTree: juniorArtifactPreviews.draftBuildTree,
      slug: juniorArtifactPreviews.slug,
    })
    .from(juniorArtifactPreviews)
    .where(
      and(
        eq(juniorArtifactPreviews.conversationId, args.threadId),
        eq(juniorArtifactPreviews.sandboxId, sandboxId),
      ),
    );
  for (const preview of previews) {
    const { checkoutPath } = preview;
    if (!checkoutPath) continue;
    // One build at a time keeps the sandbox's memory for the dev server.
    // oxlint-disable-next-line no-await-in-loop
    await withSpan(
      "artifact.draft_build",
      "artifact.draft_build",
      { conversationId: args.threadId },
      async (setSpanAttributes) => {
        setSpanAttributes({ "app.artifact.slug": preview.slug });
        try {
          const outcome = await buildArtifactDraft(app, {
            ...args,
            ...preview,
            checkoutPath,
            sandboxId,
            setSpanAttributes,
            workspace: args.sandbox.workspace,
          });
          setSpanAttributes({ "app.artifact.draft_build.outcome": outcome });
        } catch (error) {
          setSpanAttributes({ "app.artifact.draft_build.outcome": "failed" });
          logException(error, "artifact.draft_build.failed", {
            "app.artifact.slug": preview.slug,
          });
        }
      },
    );
  }
}

async function buildArtifactDraft(
  app: DraftBuildApp,
  args: {
    checkoutPath: string;
    dashboardOrigin: string;
    draftBuildManifest: ArtifactManifest | null;
    draftBuildTree: string | null;
    sandboxId: string;
    setSpanAttributes: SetSpanAttributes;
    slug: string;
    storage: Pick<AttachmentStorage, "put">;
    workspace: Workspace;
  },
): Promise<DraftBuildOutcome> {
  const { checkoutPath: cwd, slug, workspace } = args;
  if (!(await hasDraftBuildScript(workspace, cwd))) return "unsupported";
  const startedAt = new Date();
  const scratch = `${SANDBOX_SCRATCH_ROOT}/draft-builds/${randomUUID()}`;
  try {
    await workspace.runCommand({
      args: ["-p", scratch],
      cmd: "mkdir",
      timeoutMs: GIT_TIMEOUT_MS,
    });
    const tree = await workingTree(workspace, cwd, `${scratch}/index`);
    if (tree === args.draftBuildTree) return "unchanged";
    const outDir = `${scratch}/out`;
    const build = await runArtifactStep(
      (input) => workspace.runCommand(input),
      "build",
      {
        args: [DRAFT_BUILD_SCRIPT, "--outDir", outDir, "--emptyOutDir"],
        cmd: "pnpm",
        cwd,
        env: { JUNIOR_DASHBOARD_ORIGIN: args.dashboardOrigin },
        timeoutMs: BUILD_TIMEOUT_MS,
      },
    );
    // The dev preview shows the error; the build output is not logged.
    if (build.exitCode !== 0) return "build_failed";
    // Files that a tool call changed during the build do not match the tree.
    // That call's afterToolCall builds them again.
    if ((await workingTree(workspace, cwd, `${scratch}/index`)) !== tree) {
      return "changed_during_build";
    }
    const files = await readBuildOutput(workspace, outDir, "build output");
    const stored = new Set(
      Object.values(args.draftBuildManifest ?? {}).map((file) => file.sha256),
    );
    const manifest = await uploadArtifactFiles({
      files,
      slug,
      storage: args.storage,
      stored,
    });
    const uploaded = new Set(
      Object.values(manifest)
        .map((file) => file.sha256)
        .filter((sha256) => !stored.has(sha256)),
    );
    args.setSpanAttributes({
      "app.artifact.draft_build.files": files.length,
      "app.artifact.draft_build.uploaded_files": uploaded.size,
    });
    // The preview may have moved to another sandbox meanwhile.
    const saved = await app.sql
      .db()
      .update(juniorArtifactPreviews)
      .set({
        draftBuildManifest: manifest,
        draftBuildStartedAt: startedAt,
        draftBuildTree: tree,
      })
      .where(
        and(
          eq(juniorArtifactPreviews.slug, slug),
          eq(juniorArtifactPreviews.sandboxId, args.sandboxId),
          or(
            isNull(juniorArtifactPreviews.draftBuildStartedAt),
            lt(juniorArtifactPreviews.draftBuildStartedAt, startedAt),
          ),
        ),
      )
      .returning({ slug: juniorArtifactPreviews.slug });
    return saved.length > 0 ? "built" : "superseded";
  } finally {
    await workspace.runCommand({
      args: ["-rf", scratch],
      cmd: "rm",
      timeoutMs: GIT_TIMEOUT_MS,
    });
  }
}

/** Whether the checkout's framework is new enough to build drafts. */
async function hasDraftBuildScript(
  workspace: Workspace,
  cwd: string,
): Promise<boolean> {
  const body = await workspace.readFileToBuffer({ cwd, path: "package.json" });
  if (!body) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    // An edit in progress; the next tool call reads it again.
    return false;
  }
  const scripts = packageScriptsSchema.safeParse(parsed).data?.scripts;
  return Boolean(scripts && Object.hasOwn(scripts, DRAFT_BUILD_SCRIPT));
}

/**
 * The git tree of the checkout's files as they are now, tracked or not,
 * without the files that git ignores. It goes through its own index, so the
 * checkout's index and staged changes stay as they are.
 */
async function workingTree(
  workspace: Workspace,
  cwd: string,
  index: string,
): Promise<string> {
  const git = async (gitArgs: string[]) => {
    const result = await workspace.runCommand({
      args: gitArgs,
      cmd: "git",
      cwd,
      env: { GIT_INDEX_FILE: index },
      timeoutMs: GIT_TIMEOUT_MS,
    });
    if (result.exitCode !== 0) {
      throw new Error(`git ${gitArgs[0]} failed: ${result.stderr.trim()}`);
    }
    return result.stdout.trim();
  };
  await git(["read-tree", "HEAD"]);
  await git(["add", "--all"]);
  return await git(["write-tree"]);
}
