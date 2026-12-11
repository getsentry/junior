// Artifact comments: a person's comments on elements or text that they
// selected in an artifact's dev preview, sent with one web Message. They
// ride on the Message input next to its text, because the preview panel is
// core dashboard and artifacts has no plugin registration to own an input.
import {
  escapeTagText,
  renderInlineTag,
  renderTag,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { RuntimeInstructionInput } from "@/chat/agent/types";

/** One comment on a selection in an artifact's dev preview. */
const artifactCommentSchema = z
  .object({
    /** The selected element's tag, such as `h1`. Omitted for text. */
    element: z
      .string()
      .regex(/^[a-z][a-z0-9-]*$/)
      .max(64)
      .optional(),
    /** The selected text, or the start of the element's text. */
    text: z.string().max(500),
    /** The `file:line` of the artifact JSX that rendered the selection. */
    source: z.string().min(1).max(300).optional(),
    comment: z.string().trim().min(1).max(4_000),
  })
  .strict();

/** The comments of one Message, all on one artifact. */
export const artifactCommentsSchema = z
  .object({
    /** Slug of the artifact. */
    artifact: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .max(58),
    comments: z.array(artifactCommentSchema).min(1).max(50),
  })
  .strict();

export type ArtifactComments = z.output<typeof artifactCommentsSchema>;

/**
 * Render a Message's artifact comments as their own prompt input. The
 * selected text is quoted from the page; each comment is the person's.
 */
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

/** The person's words in a Message's artifact comments: its request. */
export function artifactCommentsText(comments: ArtifactComments): string {
  return comments.comments.map((comment) => comment.comment).join("\n");
}
