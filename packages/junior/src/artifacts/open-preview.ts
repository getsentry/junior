/**
 * Start the dev server of an artifact's checkout and record its dev preview,
 * for openArtifactPreview and createArtifact.
 */
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { juniorArtifactPreviews } from "@/db/schema/artifacts";
import {
  DEV_SERVER_PORT,
  pollPreviewServer,
  type PreviewServerPoll,
  previewServerLog,
  startPreviewServer,
} from "./preview-server";
import {
  annotateArtifact,
  artifactDirectory,
  artifactPreviewUrl,
  pageTitle,
  type ArtifactToolArgs,
} from "./tool-support";

type ServerApp = Pick<AppContext, "config">;

const START_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 1_000;

/** What starting a dev preview needs beyond the artifact tools' args. */
export interface PreviewToolArgs extends ArtifactToolArgs {
  activeSandboxId(): Promise<string>;
  createPreview(port: number): Promise<string>;
}

/**
 * Start the dev server in `cwd` and wait until it answers. Returns the
 * sandbox's public URL of its port. Throws the server's output when it does
 * not start.
 */
export async function serveDevServer(
  app: ServerApp,
  sandbox: {
    createPreview(port: number): Promise<string>;
    workspace: SandboxWorkspace;
  },
  server: { cwd: string; domain: string; sandboxId: string; slug: string },
): Promise<string> {
  const { workspace } = sandbox;
  await startPreviewServer(app, workspace, server);
  const deadline = Date.now() + START_TIMEOUT_MS;
  let poll: PreviewServerPoll = "starting";
  while (poll === "starting" && Date.now() < deadline) {
    // Each poll waits for the one before it.
    // oxlint-disable-next-line no-await-in-loop
    poll = await pollPreviewServer(app, workspace, server);
    if (poll === "starting") {
      // oxlint-disable-next-line no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }
  if (poll !== "answers") {
    throw new ToolInputError(
      `The dev server did not start. Fix the error in its output, then call openArtifactPreview.\n${await previewServerLog(workspace)}`,
      { reason: "artifact_preview_not_started" },
    );
  }
  return await sandbox.createPreview(DEV_SERVER_PORT);
}

/**
 * Start the dev server in `cwd`, wait until it answers, and serve it at the
 * artifact's dev preview URL. Returns the preview's card and URL.
 */
export async function openPreview(
  args: PreviewToolArgs,
  { cwd, slug }: { cwd: string; slug: string },
) {
  const { workspace } = args;
  const sandboxId = await args.activeSandboxId();
  const upstreamUrl = await serveDevServer(args.app, args, {
    cwd,
    domain: args.domain,
    sandboxId,
    slug,
  });
  const preview = {
    checkoutPath: cwd,
    conversationId: args.conversationId,
    // This preview replaces a viewer's reopen, so a late job of it does
    // nothing.
    reopenId: null,
    reopenStatus: null,
    reopenUpdatedAt: null,
    sandboxId,
    updatedAt: new Date(),
    upstreamUrl,
  };
  const db = args.app.sql.db();
  const [existing] = await db
    .select({ slug: juniorArtifactPreviews.slug })
    .from(juniorArtifactPreviews)
    .where(eq(juniorArtifactPreviews.slug, slug));
  await db
    .insert(juniorArtifactPreviews)
    .values({ ...preview, slug })
    .onConflictDoUpdate({
      set: preview,
      target: juniorArtifactPreviews.slug,
    });
  const index = await workspace.readFileToBuffer({
    cwd,
    path: `${artifactDirectory(slug)}/index.html`,
  });
  const objectCards = await annotateArtifact(args, {
    action: existing ? "changed" : "created",
    preview: true,
    slug,
    title: pageTitle(index) ?? slug,
  });
  return { objectCards, url: artifactPreviewUrl(args.domain, slug) };
}
