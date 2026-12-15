/**
 * Start the dev server of an artifact's checkout and record its dev preview,
 * for openArtifactPreview and createArtifact.
 */
import { eq } from "drizzle-orm";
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

const START_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 1_000;

/** What starting a dev preview needs beyond the artifact tools' args. */
export interface PreviewToolArgs extends ArtifactToolArgs {
  activeSandboxId(): Promise<string>;
  createPreview(port: number): Promise<string>;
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
  const server = { cwd, domain: args.domain, sandboxId, slug };
  await startPreviewServer(args.app, workspace, server);
  const deadline = Date.now() + START_TIMEOUT_MS;
  let poll: PreviewServerPoll = "starting";
  while (poll === "starting" && Date.now() < deadline) {
    // Each poll waits for the one before it.
    // oxlint-disable-next-line no-await-in-loop
    poll = await pollPreviewServer(args.app, workspace, server);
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

  const upstreamUrl = await args.createPreview(DEV_SERVER_PORT);
  const preview = {
    checkoutPath: cwd,
    conversationId: args.conversationId,
    // A draft build of this checkout follows the tool call. Until then,
    // this Thread's readers must not see another Thread's draft build.
    draftBuildManifest: null,
    draftBuildStartedAt: null,
    draftBuildTree: null,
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
