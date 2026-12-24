import * as z from "zod";
import { ARTIFACT_PUBLISH_STATUSES } from "@/db/artifact";

export const artifactDraftPublishSchema = z.object({
  error: z.string().nullable(),
  status: z.enum(ARTIFACT_PUBLISH_STATUSES),
  updatedAt: z.string().datetime(),
});

export const artifactVersionsSchema = z.object({
  canPublish: z.boolean(),
  canUnpublish: z.boolean(),
  draftBuildUrl: z.string().url().nullable(),
  draftSavedAt: z.string().datetime().nullable(),
  publish: artifactDraftPublishSchema.nullable(),
  versions: z.array(
    z.object({
      commitSha: z.string(),
      createdAt: z.string().datetime(),
      message: z.string().nullable(),
      published: z.boolean(),
      url: z.string().url(),
    }),
  ),
});

export const artifactPublishedSchema = z.object({
  publishedCommitSha: z.string().nullable(),
});
