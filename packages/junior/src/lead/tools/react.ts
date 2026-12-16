import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { openRequests } from "../requests";
import { reactionFields, requestId, requestLabel } from "../decision";

export const reactToolDefinition = zodToolDefinition({
  description:
    "Close a Request with a reaction alone, for example when someone says thanks. Only use this when they need no work, decision, or written answer.",
  exposure: "modelOnly",
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: false,
  },
  inputSchema: z
    .object({
      emoji: reactionFields.emoji.describe(
        "Reaction to leave on the person's Message.",
      ),
      request: requestId
        .optional()
        .describe("Open Request id. Omit for the single current Request."),
    })
    .strict(),
  outputSchema: juniorToolOutputSchema.extend(reactionFields),
});

/** Acknowledge a person's Message that needs no work or written answer. */
export function createReactTool(context: ToolRuntimeContext) {
  return zodTool({
    ...reactToolDefinition,
    execute: async (input) => {
      const seq = (await openRequests(context)).select(input.request);
      if (seq === undefined)
        throw new ToolInputError("There is no open Request to react to.");
      const request = requestLabel(seq);
      return { emoji: input.emoji, request };
    },
  });
}
