/**
 * Own the operations that let a person pick which saved version of an
 * artifact is published, or unpublish it, from its dev preview. Publishing
 * new changes builds them in the sandbox, which only the agent does.
 */
import * as z from "zod";
import { throwApiError } from "@/api/http";
import {
  defineOperation,
  readAnnotations,
  type SignedInOperation,
  writeAnnotations,
} from "@/api/operation";
import type { AppContext } from "@/app/context-types";
import { readVisibleArtifactPreview } from "./preview";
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
  return artifact;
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
    const artifact = await requireVisibleArtifact(app, viewer.id, slug);
    const config = artifactToolConfig(app);
    if (!config) throwApiError(404, "Artifact not found.");
    const versions = await listArtifactVersions(app.sql, slug);
    return {
      canUnpublish: artifact.ownerUserId === viewer.id,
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
    const artifact = await requireVisibleArtifact(app, viewer.id, slug);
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
  publishArtifactVersionOperation,
  unpublishArtifactOperation,
];
