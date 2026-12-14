/**
 * Own the operations that let a viewer open an artifact's dev preview
 * without asking the agent: read whether it runs, and start it again.
 */
import { eq } from "drizzle-orm";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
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
  artifactPreviewReopenState,
  requestArtifactPreviewReopen,
} from "./preview-reopen";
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
    if (!(await previewSandboxRuns(app, preview))) {
      const reopen = artifactPreviewReopenState(preview);
      return {
        status:
          reopen === "in_progress"
            ? "starting"
            : reopen === "failed"
              ? "unavailable"
              : "stopped",
      };
    }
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

// Resume a preview's sandbox, or return undefined when it is gone.
async function resumeSandbox(
  app: Pick<AppContext, "sandboxProvider">,
  name: string,
) {
  try {
    return await app.sandboxProvider.getSession({ name });
  } catch (error) {
    if (app.sandboxProvider.errors.isMissing(error)) return undefined;
    throw error;
  }
}

/**
 * Start an artifact's dev preview again with no Turn: in its sandbox, or in
 * a new one when that is gone. It returns before the dev server answers.
 */
export const startArtifactPreviewOperation = defineOperation({
  name: "startArtifactPreview",
  description:
    "Start an artifact's dev preview again, in a new sandbox when its own is gone.",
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
    if (!config) return { status: "unavailable" };
    const session = preview.checkoutPath
      ? await resumeSandbox(app, preview.sandboxId)
      : undefined;
    // The sandbox or its checkout is gone, so a job opens the preview again
    // in a new sandbox.
    if (
      !session ||
      !preview.checkoutPath ||
      !(await checkoutExists(session, preview.checkoutPath))
    ) {
      await requestArtifactPreviewReopen(app, { slug, userId: viewer.id });
      return { status: "starting" };
    }
    const server = {
      cwd: preview.checkoutPath,
      domain: config.domain,
      sandboxId: preview.sandboxId,
      slug,
    };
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
  ...artifactVersionOperations,
];
