/** The REST shapes of the artifact version operations. */
import * as z from "zod";

/**
 * The saved versions of an artifact, newest first. `message` is the subject
 * of its commit, null on versions saved before it was. `url` serves the
 * version: the published host for the published one, which anyone who can
 * sign in may open, and else a version host for the people who can read the
 * dev preview's Thread.
 */
export const artifactVersionsSchema = z.object({
  /** The viewer owns the artifact, so they can unpublish it. */
  canUnpublish: z.boolean(),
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
