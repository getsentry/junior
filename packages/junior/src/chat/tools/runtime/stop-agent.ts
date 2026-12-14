import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import { stopChildAgent } from "@/chat/child-agents/stop";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { AGENTS_TOOL_SOURCE } from "@/chat/child-agents/tool-source";

const stopAgentOutputSchema = juniorToolOutputSchema.extend({
  conversation_id: z.string().min(1).describe("Stopped child conversation ID"),
  stopped: z
    .boolean()
    .describe(
      "True when work was stopped. False when the child agent had already stopped.",
    ),
});

export const stopAgentToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: AGENTS_TOOL_SOURCE,
  description:
    "Stop a child agent that this conversation started, and every child agent it started. Use it when the child agent's work is no longer needed or goes in the wrong direction. A stopped child agent sends no result. To give it new work later, use messageAgent.",
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  inputSchema: z
    .object({
      conversation_id: z
        .string()
        .trim()
        .min(1)
        .describe(
          "Child conversation ID from startAgent or listAgents to stop",
        ),
    })
    .strict(),
  outputSchema: stopAgentOutputSchema,
});

/** Create the tool that stops one child agent of one conversation. */
export function createStopAgentTool(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  conversationId: string,
) {
  return zodTool({
    ...stopAgentToolDefinition,
    execute: async (input) => {
      const stopped = await stopChildAgent(app, {
        childConversationId: input.conversation_id,
        parentConversationId: conversationId,
      });
      if (!stopped) {
        throw new ToolInputError(
          `${input.conversation_id} is not a child agent of this conversation. Use listAgents to find its conversation_id.`,
        );
      }
      return {
        conversation_id: input.conversation_id,
        stopped: stopped.stopped,
      };
    },
  });
}
