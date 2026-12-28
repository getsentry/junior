import {
  escapeTagText,
  renderInlineTag,
  renderTag,
} from "@sentry/junior-plugin-api";
import type { RuntimeInstructionInput } from "@/chat/agent/instruction-input";
import {
  artifactCommentsText,
  type ArtifactComments,
} from "@/threads/artifact-comments";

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
