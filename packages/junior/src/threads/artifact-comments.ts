import * as z from "zod";

const artifactCommentSchema = z
  .object({
    element: z
      .string()
      .regex(/^[a-z][a-z0-9-]*$/)
      .max(64)
      .optional(),
    text: z.string().max(500),
    source: z.string().min(1).max(300).optional(),
    comment: z.string().trim().min(1).max(4_000),
  })
  .strict();

export const artifactCommentsSchema = z
  .object({
    artifact: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .max(58),
    comments: z.array(artifactCommentSchema).min(1).max(50),
  })
  .strict();

export type ArtifactComments = z.output<typeof artifactCommentsSchema>;

export function artifactCommentsText(comments: ArtifactComments): string {
  return comments.comments.map((comment) => comment.comment).join("\n");
}
