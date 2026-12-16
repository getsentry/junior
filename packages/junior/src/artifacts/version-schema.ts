import * as z from "zod";
import { ARTIFACT_PUBLISH_STATUSES } from "./types";

export const artifactDraftPublishSchema = z.object({
  error: z.string().nullable(),
  status: z.enum(ARTIFACT_PUBLISH_STATUSES),
  updatedAt: z.string().datetime(),
});

const artifactChangeRequestSchema = z.object({
  messageId: z.string(),
  text: z.string(),
});

export const artifactVersionsSchema = z.object({
  canPublish: z.boolean(),
  canUnpublish: z.boolean(),
  draftBuildUrl: z.string().url().nullable(),
  draftRequests: z.array(artifactChangeRequestSchema).optional(),
  draftSavedAt: z.string().datetime().nullable(),
  publish: artifactDraftPublishSchema.nullable(),
  versions: z.array(
    z.object({
      commitSha: z.string(),
      createdAt: z.string().datetime(),
      message: z.string().nullable(),
      published: z.boolean(),
      request: artifactChangeRequestSchema.nullable().optional(),
      url: z.string().url(),
    }),
  ),
});

export const artifactPublishedSchema = z.object({
  publishedCommitSha: z.string().nullable(),
});
