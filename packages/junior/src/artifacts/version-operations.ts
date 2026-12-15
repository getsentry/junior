/**
 * Own the operations that let a person publish an artifact from its dev
 * preview: its unpublished draft, or a saved version. They can also
 * unpublish it.
 */
import * as z from "zod";
import { throwApiError } from "@/api/http";
import {
  defineOperation,
  readAnnotations,
  type SignedInOperation,
  writeAnnotations,
} from "@/api/operation";
import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import {
  canAddThreadMessages,
  readThreadAccessFromSql,
} from "@/threads/access";
import { readVisibleArtifactPreview } from "./preview";
import { sendArtifactPublishJob } from "./publish-job";
import {
  finishArtifactPublish,
  readArtifactDraftSavedAt,
  readArtifactPublish,
  requestArtifactPublish,
  type ArtifactPublish,
} from "./publish-store";
import {
  listArtifactVersions,
  publishSavedArtifactVersion,
  readArtifact,
  readPublishedCommit,
  unpublishArtifact,
} from "./store";
import {
  artifactToolConfig,
  artifactUrl,
  artifactVersionUrl,
} from "./tool-support";
import {
  artifactDraftPublishSchema,
  artifactPublishedSchema,
  artifactVersionsSchema,
} from "./version-schema";

const slugSchema = z.string().min(1);

// The versions are for the people who work on the artifact in its Thread.
async function requireVisibleArtifact(
  app: Pick<AppContext, "sql">,
  viewerId: string,
  slug: string,
) {
  const [preview, artifact] = await Promise.all([
    readVisibleArtifactPreview(app.sql, slug, viewerId),
    readArtifact(app.sql, slug),
  ]);
  // A viewer who cannot read its Thread gets the same 404 as a missing one.
  if (!preview || !artifact) throwApiError(404, "Artifact not found.");
  return { artifact, preview };
}

// Publishing a draft acts in the Thread, as a message there would.
async function canPublishIn(
  app: Pick<AppContext, "sql">,
  viewer: User,
  threadId: string,
): Promise<boolean> {
  const access = await readThreadAccessFromSql(
    app.sql.db(),
    [threadId],
    viewer,
  );
  return canAddThreadMessages(access.get(threadId));
}

function draftPublishOutput(
  publish: ArtifactPublish,
): z.output<typeof artifactDraftPublishSchema> {
  return { ...publish, updatedAt: publish.updatedAt.toISOString() };
}

/** Read the saved versions of an artifact. */
export const listArtifactVersionsOperation = defineOperation({
  name: "listArtifactVersions",
  description: "Read the saved versions of an artifact, newest first.",
  input: z.object({ slug: slugSchema }).strict(),
  output: artifactVersionsSchema,
  annotations: readAnnotations,
  run: async (
    viewer,
    { slug },
    { app },
  ): Promise<z.output<typeof artifactVersionsSchema>> => {
    const { artifact, preview } = await requireVisibleArtifact(
      app,
      viewer.id,
      slug,
    );
    const config = artifactToolConfig(app);
    if (!config) throwApiError(404, "Artifact not found.");
    const [versions, draftSavedAt, publish, canPublish] = await Promise.all([
      listArtifactVersions(app.sql, slug),
      readArtifactDraftSavedAt(app.sql, slug),
      readArtifactPublish(app.sql, slug),
      canPublishIn(app, viewer, preview.conversationId),
    ]);
    return {
      canPublish,
      canUnpublish: artifact.ownerUserId === viewer.id,
      draftBuildUrl: preview.draftBuildTree
        ? artifactVersionUrl(config.domain, slug, preview.draftBuildTree)
        : null,
      draftSavedAt: draftSavedAt?.toISOString() ?? null,
      publish: publish ? draftPublishOutput(publish) : null,
      versions: versions.map((version) => ({
        commitSha: version.commitSha,
        createdAt: version.createdAt.toISOString(),
        message: version.message,
        published: version.published,
        // The published version serves from the published host, where the
        // CDN keeps its files. Version hosts are never cached.
        url: version.published
          ? artifactUrl(config.domain, slug)
          : artifactVersionUrl(config.domain, slug, version.commitSha),
      })),
    };
  },
  api: { method: "GET", path: "/api/artifacts/:slug/versions" },
});

/** Make a saved version of an artifact the published one. */
export const publishArtifactVersionOperation = defineOperation({
  name: "publishArtifactVersion",
  description: "Make a saved version of an artifact the published one.",
  input: z
    .object({ commitSha: z.string().regex(/^[0-9a-f]{40}$/), slug: slugSchema })
    .strict(),
  output: artifactPublishedSchema,
  annotations: writeAnnotations,
  run: async (
    viewer,
    { commitSha, slug },
    { app },
  ): Promise<z.output<typeof artifactPublishedSchema>> => {
    await requireVisibleArtifact(app, viewer.id, slug);
    const published = await publishSavedArtifactVersion(app.sql, {
      commitSha,
      expectedCommitSha: await readPublishedCommit(app.sql, slug),
      slug,
    });
    if (!published) {
      throwApiError(409, "That version changed. Reload and try again.");
    }
    return { publishedCommitSha: commitSha };
  },
  api: {
    method: "POST",
    path: "/api/artifacts/:slug/versions/:commitSha/publish",
  },
});

/**
 * Publish an artifact's unpublished draft as the viewer, in a job of its
 * own. A publish already in progress stays the one that runs.
 */
export const publishArtifactDraftOperation = defineOperation({
  name: "publishArtifactDraft",
  description:
    "Publish the unpublished changes of an artifact. It runs in the background; read the artifact's versions for its progress.",
  input: z.object({ slug: slugSchema }).strict(),
  output: artifactDraftPublishSchema,
  annotations: writeAnnotations,
  run: async (
    viewer,
    { slug },
    { app },
  ): Promise<z.output<typeof artifactDraftPublishSchema>> => {
    const { preview } = await requireVisibleArtifact(app, viewer.id, slug);
    if (!artifactToolConfig(app)) throwApiError(404, "Artifact not found.");
    if (!(await canPublishIn(app, viewer, preview.conversationId))) {
      throwApiError(
        403,
        "Only participants can publish. Join the conversation first.",
      );
    }
    if (!(await readArtifactDraftSavedAt(app.sql, slug))) {
      throwApiError(409, "There are no unpublished changes.");
    }
    const request = await requestArtifactPublish(app.sql, {
      conversationId: preview.conversationId,
      requestedByUserId: viewer.id,
      slug,
    });
    if (request) {
      try {
        await sendArtifactPublishJob(app, request);
      } catch (error) {
        await finishArtifactPublish(app.sql, request, {
          error: "Publishing didn't start. Try again.",
          status: "failed",
        });
        throwApiError(500, "Publishing didn't start. Try again.", error);
      }
    }
    const publish = await readArtifactPublish(app.sql, slug);
    if (!publish) throw new Error("A requested artifact publish has no row");
    return draftPublishOutput(publish);
  },
  api: { method: "POST", path: "/api/artifacts/:slug/publish" },
});

/** Stop serving an artifact. Only its owner can. */
export const unpublishArtifactOperation = defineOperation({
  name: "unpublishArtifact",
  description: "Stop serving an artifact. Only its owner can.",
  input: z.object({ slug: slugSchema }).strict(),
  output: artifactPublishedSchema,
  annotations: writeAnnotations,
  run: async (
    viewer,
    { slug },
    { app },
  ): Promise<z.output<typeof artifactPublishedSchema>> => {
    const { artifact } = await requireVisibleArtifact(app, viewer.id, slug);
    if (artifact.ownerUserId !== viewer.id) {
      throwApiError(403, "Only the owner of this artifact can unpublish it.");
    }
    await unpublishArtifact(app.sql, slug);
    return { publishedCommitSha: null };
  },
  api: { method: "POST", path: "/api/artifacts/:slug/unpublish" },
});

/** Every artifact version operation. */
export const artifactVersionOperations: readonly SignedInOperation[] = [
  listArtifactVersionsOperation,
  publishArtifactDraftOperation,
  publishArtifactVersionOperation,
  unpublishArtifactOperation,
];
