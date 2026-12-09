import * as z from "zod";
import { turnStartedChildAgent } from "@/chat/child-agents/turn-start-record";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolState } from "@/chat/tool-support/types";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";

export const noReplyToolDefinition = zodToolDefinition({
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: true,
  },
  description: "End the Turn quietly, without a reply.",
  exposure: "modelOnly",
  inputSchema: z
    .object({
      note: z
        .string()
        .trim()
        .min(1)
        .nullable()
        .optional()
        .describe(
          "Outcome to keep in the conversation, such as a routine fix that worked. A parent agent or a watcher of this conversation can get it. Omit it when a person asked for no reply. Null is the same as omitted.",
        ),
    })
    .strict(),
  outputSchema: juniorToolOutputSchema.extend({
    note: z.string().optional(),
  }),
});

/**
 * Create the tool that ends a Turn with no reply. A person's Turn that
 * started a child agent cannot end quietly: the person would see no sign
 * that work goes on until the child's result arrives.
 */
export function createNoReplyTool(turn: {
  personInput: boolean;
  state: ToolState;
}) {
  return zodTool({
    ...noReplyToolDefinition,
    execute: async (input) => {
      if (turn.personInput && turnStartedChildAgent(turn.state)) {
        throw new ToolInputError(
          "This Turn answers a person and started a child agent, so it cannot end without a reply. Reply in one or two sentences: say what runs now and that the result comes later.",
          { reason: "person_turn_started_child_agent" },
        );
      }
      return input.note ? { note: input.note } : {};
    },
  });
}
