import { eq } from "drizzle-orm";
import * as z from "zod";
import { throwApiError } from "@/operations/http";
import {
  defineOperation,
  readAnnotations,
  type SignedInOperation,
  writeAnnotations,
} from "@/operations/operation";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorArtifactPreviews } from "@/db/schema/artifacts";
import { previewSandboxRuns, readVisibleArtifactPreview } from "./preview";
import {
  artifactPreviewStartSchema,
  artifactPreviewStatusSchema,
} from "./preview-schema";
import {
  checkoutExists,
  DEV_SERVER_PORT,
  pollPreviewServer,
  startPreviewServer,
} from "./preview-server";
import { artifactToolConfig } from "./tool-support";
import { artifactVersionOperations } from "./version-operations";

const paramsSchema = z.object({ slug: z.string().min(1) }).strict();

async function requirePreview(
  db: JuniorSqlDatabase,
  slug: string,
  viewerId: string,
) {
  const preview = await readVisibleArtifactPreview(db, slug, viewerId);
  if (!preview) throwApiError(404, "Dev preview not found.");
  return preview;
}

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
    const running =
      (await pollPreviewServer(app, session, server)) === "answers";
    if (!running) await startPreviewServer(app, session, server);
    const upstreamUrl = await session.createPreview?.(DEV_SERVER_PORT);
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

export const artifactOperations: readonly SignedInOperation[] = [
  getArtifactPreviewOperation,
  startArtifactPreviewOperation,
  ...artifactVersionOperations,
];
