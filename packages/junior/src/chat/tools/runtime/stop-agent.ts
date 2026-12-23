import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { AttachmentsContext } from "@/chat/attachments/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import * as z from "zod";
import { stopChildAgent } from "@/threads/actions/stop-child-agents";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { AGENTS_TOOL_SOURCE } from "@/chat/child-agents/tool-source";

const stopAgentOutputSchema = juniorToolOutputSchema.extend({
  thread_id: z.string().min(1).describe("Stopped child conversation ID"),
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
      thread_id: z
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

export function createStopAgentTool(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    ThreadsContext &
    Pick<PluginsContext, "catalog" | "plugins"> &
    Pick<AttachmentsContext, "attachmentStorage"> &
    GatewayProvidersContext &
    CoreHooksContext,
  threadId: string,
) {
  return zodTool({
    ...stopAgentToolDefinition,
    execute: async (input) => {
      const stopped = await stopChildAgent(app, {
        childThreadId: input.thread_id,
        parentThreadId: threadId,
      });
      if (!stopped) {
        throw new ToolInputError(
          `${input.thread_id} is not a child agent of this conversation. Use listAgents to find its thread_id.`,
        );
      }
      return {
        thread_id: input.thread_id,
        stopped: stopped.stopped,
      };
    },
  });
}
