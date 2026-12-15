/** The REST shapes of the artifact version operations. */
import * as z from "zod";
import { ARTIFACT_PUBLISH_STATUSES } from "./types";

/**
 * The latest publish of an artifact's draft that a person asked for from its
 * dev preview. `error` says why it failed, for the person who asked.
 */
export const artifactDraftPublishSchema = z.object({
  error: z.string().nullable(),
  status: z.enum(ARTIFACT_PUBLISH_STATUSES),
  updatedAt: z.string().datetime(),
});

/**
 * The saved versions of an artifact, newest first. `message` is the subject
 * of its commit, null on versions saved before it was. `url` serves the
 * version: the published host for the published one, which anyone who can
 * sign in may open, and else a version host for the people who can read the
 * dev preview's Thread.
 */
export const artifactVersionsSchema = z.object({
  /** The viewer may post in the preview's Thread, so may publish its draft. */
  canPublish: z.boolean(),
  /** The viewer owns the artifact, so they can unpublish it. */
  canUnpublish: z.boolean(),
  /**
   * The newest build of the dev preview's files, at a version host for the
   * people who can read its Thread, or null for none. It serves with no dev
   * server running.
   */
  draftBuildUrl: z.string().url().nullable(),
  /** When the draft that no version has yet was saved, or null for none. */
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

/** The commit that an artifact publishes after a change, or null for none. */
export const artifactPublishedSchema = z.object({
  publishedCommitSha: z.string().nullable(),
});
