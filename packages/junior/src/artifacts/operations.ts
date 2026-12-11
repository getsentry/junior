/**
 * Own the operations that let a viewer open an artifact's dev preview
 * without asking the agent: read whether it runs, and start it again.
 */
import { eq } from "drizzle-orm";
import * as z from "zod";
import { throwApiError } from "@/api/http";
import {
  defineOperation,
  readAnnotations,
  type SignedInOperation,
  writeAnnotations,
} from "@/api/operation";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorArtifactPreviews } from "@/db/schema/artifacts";
import { previewSandboxRuns, readVisibleArtifactPreview } from "./preview";
import {
  checkoutExists,
  DEV_SERVER_PORT,
  pollPreviewServer,
  startPreviewServer,
} from "./preview-server";
import { artifactToolConfig } from "./tool-support";

const paramsSchema = z.object({ slug: z.string().min(1) }).strict();

/**
 * The state of an artifact's dev preview. `starting`: its dev server runs
 * but does not answer yet. `stopped`: its dev server or sandbox stopped.
 */
const artifactPreviewStatusSchema = z.object({
  status: z.enum(["running", "starting", "stopped"]),
});

/**
 * The result of a start. `starting`: poll the status until it runs.
 * `unavailable`: only the agent can open it again, such as when its
 * sandbox is gone.
 */
const artifactPreviewStartSchema = z.object({
  status: z.enum(["running", "starting", "unavailable"]),
});

async function requirePreview(
  db: JuniorSqlDatabase,
  slug: string,
  viewerId: string,
) {
  const preview = await readVisibleArtifactPreview(db, slug, viewerId);
  // A viewer who cannot read its Thread gets the same 404 as a missing one.
  if (!preview) throwApiError(404, "Dev preview not found.");
  return preview;
}

/** Read whether an artifact's dev preview runs. */
export const getArtifactPreviewOperation = defineOperation({
  name: "getArtifactPreview",
  description: "Read whether an artifact's dev preview runs.",
  input: paramsSchema,
  output: artifactPreviewStatusSchema,
  annotations: readAnnotations,
  run: async (
    viewer,
    { slug },
    { app },
  ): Promise<z.output<typeof artifactPreviewStatusSchema>> => {
    const preview = await requirePreview(app.sql, slug, viewer.id);
    // Check before the session, which would start a stopped sandbox.
    if (!(await previewSandboxRuns(app, preview))) return { status: "stopped" };
    const session = await app.sandboxProvider.getSession({
      name: preview.sandboxId,
    });
    const poll = await pollPreviewServer(app, session, preview);
    return {
      status:
        poll === "answers" ? "running" : poll === "exited" ? "stopped" : poll,
    };
  },
  api: { method: "GET", path: "/api/artifacts/:slug/preview" },
});

/**
 * Start an artifact's dev preview again in its Thread's sandbox, with no
 * Turn. It returns before the dev server answers.
 */
export const startArtifactPreviewOperation = defineOperation({
  name: "startArtifactPreview",
  description: "Start an artifact's dev preview again in its Thread's sandbox.",
  input: paramsSchema,
  output: artifactPreviewStartSchema,
  annotations: writeAnnotations,
  run: async (
    viewer,
    { slug },
    { app },
  ): Promise<z.output<typeof artifactPreviewStartSchema>> => {
    const preview = await requirePreview(app.sql, slug, viewer.id);
    const config = artifactToolConfig(app);
    // A preview from before the checkout was stored cannot start here.
    if (!config || !preview.checkoutPath) return { status: "unavailable" };
    let session;
    try {
      session = await app.sandboxProvider.getSession({
        name: preview.sandboxId,
      });
    } catch (error) {
      if (app.sandboxProvider.errors.isMissing(error)) {
        return { status: "unavailable" };
      }
      throw error;
    }
    const server = {
      cwd: preview.checkoutPath,
      domain: config.domain,
      sandboxId: preview.sandboxId,
      slug,
    };
    if (!(await checkoutExists(session, server.cwd))) {
      return { status: "unavailable" };
    }
    // Another viewer may have started it already.
    const running =
      (await pollPreviewServer(app, session, server)) === "answers";
    if (!running) await startPreviewServer(app, session, server);
    const upstreamUrl = await session.createPreview?.(DEV_SERVER_PORT);
    // A new `updatedAt` makes the proxy check the sandbox again.
    await app.sql
      .db()
      .update(juniorArtifactPreviews)
      .set({
        updatedAt: new Date(),
        ...(upstreamUrl ? { upstreamUrl } : undefined),
      })
      .where(eq(juniorArtifactPreviews.slug, slug));
    return { status: running ? "running" : "starting" };
  },
  api: { method: "POST", path: "/api/artifacts/:slug/preview/start" },
});

/** Every artifact operation. */
export const artifactOperations: readonly SignedInOperation[] = [
  getArtifactPreviewOperation,
  startArtifactPreviewOperation,
];
