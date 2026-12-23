import {
  escapeTagText,
  renderInlineTag,
  renderTag,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { RuntimeInstructionInput } from "@/chat/agent/instruction-input";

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

export function artifactCommentsInput(
  comments: ArtifactComments,
): RuntimeInstructionInput {
  return {
    kind: "runtime",
    text: renderTag("artifact-comments", { artifact: comments.artifact }, [
      "Comments on the artifact's dev preview. `source` is the JSX that rendered the selection; when that line does not hold the selected text, search the artifact for it.",
      ...comments.comments.map((comment) =>
        renderTag(
          "comment",
          { element: comment.element, source: comment.source },
          [
            ...(comment.text
              ? [renderInlineTag("selected", escapeTagText(comment.text))]
              : []),
            escapeTagText(comment.comment),
          ],
        ),
      ),
    ]),
    requestText: artifactCommentsText(comments),
  };
}

export function artifactCommentsText(comments: ArtifactComments): string {
  return comments.comments.map((comment) => comment.comment).join("\n");
}
