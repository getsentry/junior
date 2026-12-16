import * as z from "zod";
import { isLegacyNoReplyMarker } from "@/chat/no-reply";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { replyTextSchema } from "@/chat/turn-answer";
import { openRequests } from "../requests";
import {
  reactionFields,
  requestLabel,
  requestId,
  requestOutcomes,
} from "../decision";

export const leadReplyToolDefinition = zodToolDefinition({
  description:
    "Call reply alone to post the complete answer, requested result, or unrecoverable failure in this Thread. The person sees only this message. For thanks, use react instead. After handoff or a question card, end without reply until the result or answer arrives.",
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
    readOnlyHint: false,
  },
  exposure: "modelOnly",
  inputSchema: z
    .object({
      text: z
        .string()
        .describe(
          "Self-contained answer or verified result with relevant links. Use react for an emoji. For silence, finish with private assistant text.",
        ),
      done: z
        .array(requestId)
        .optional()
        .describe(
          "Open Request ids this answer completes, such as R1. Omit both lists for the single current Request.",
        ),
      failed: z
        .array(requestId)
        .optional()
        .describe("Open Request ids that cannot be completed."),
    })
    .strict(),
  outputSchema: juniorToolOutputSchema.extend({
    text: z.string(),
    requests: requestOutcomes,
  }),
});

/** Set the one public answer of a Lead Turn. Delivery closes its Requests. */
export function createLeadReplyTool(context: ToolRuntimeContext) {
  return zodTool({
    ...leadReplyToolDefinition,
    execute: async (input) => {
      const text = replyTextSchema.safeParse(input.text);
      if (!text.success || isLegacyNoReplyMarker(input.text)) {
        throw new ToolInputError(
          "Give the person a complete message or end without reply.",
        );
      }
      if (reactionFields.emoji.safeParse(text.data).success) {
        throw new ToolInputError(
          "Use react for a standalone reaction. Use reply for a written answer.",
        );
      }
      const open = await openRequests(context);
      const single =
        input.done === undefined && input.failed === undefined
          ? open.select()
          : undefined;
      const done =
        input.done ?? (single !== undefined ? [requestLabel(single)] : []);
      const failed = input.failed ?? [];
      const ids = [...done, ...failed];
      if (ids.length === 0)
        throw new ToolInputError(
          "Name the open Request this reply answers. If none is open, end without reply.",
        );
      if (new Set(ids).size !== ids.length)
        throw new ToolInputError(
          "List each Request once in either done or failed.",
        );
      for (const id of ids) open.requireReady(id);
      return { text: text.data, requests: { done, failed } };
    },
  });
}
