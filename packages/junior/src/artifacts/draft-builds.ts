import type { ObjectCardsContext } from "@/chat/object-cards/context";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import * as z from "zod";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { TurnStep } from "@/chat/plugin-hooks/core-registration";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { logException, type SetSpanAttributes, withSpan } from "@/chat/logging";
import { SANDBOX_SCRATCH_ROOT } from "@/chat/sandbox/paths";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import { juniorArtifactPreviews } from "@/db/schema/artifacts";
import { readBuildOutput } from "./build-output";
import { runArtifactStep } from "./checkout";
import { commentsDashboardOrigin } from "./preview-server";
import { artifactToolConfig, GIT_TIMEOUT_MS } from "./tool-support";
import type { ArtifactManifest } from "@/db/artifact";
import { uploadArtifactFiles } from "./upload";

const BUILD_TIMEOUT_MS = 2 * 60_000;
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

type DraftBuildApp = Pick<BaseContext, "config" | "sql"> &
  Pick<PluginsContext, "coreRegistrations">;
type DraftBuildSandbox = Pick<TurnStep["sandbox"], "sandboxRef" | "workspace">;
type Workspace = Pick<SandboxWorkspace, "readFileToBuffer" | "runCommand">;

type DraftBuildOutcome =
  | "build_failed"
  | "built"
  | "changed_during_build"
  | "superseded"
  | "unchanged"
  | "unsupported";

export interface ArtifactDraftBuilds {
  afterToolCall(toolName: string): void;
  settle(): Promise<void>;
}

export function createArtifactDraftBuilds(
  app: ObjectCardsContext & DraftBuildApp,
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
        eq(juniorArtifactPreviews.threadId, args.threadId),
        eq(juniorArtifactPreviews.sandboxId, sandboxId),
      ),
    );
  for (const preview of previews) {
    const { checkoutPath } = preview;
    if (!checkoutPath) continue;
    // oxlint-disable-next-line no-await-in-loop
    await withSpan(
      "artifact.draft_build",
      "artifact.draft_build",
      { threadId: args.threadId },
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
    if (build.exitCode !== 0) return "build_failed";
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
    return false;
  }
  const scripts = packageScriptsSchema.safeParse(parsed).data?.scripts;
  return Boolean(scripts && Object.hasOwn(scripts, DRAFT_BUILD_SCRIPT));
}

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
