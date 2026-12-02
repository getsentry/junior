import * as z from "zod";
import { createTimerWatch } from "@/chat/events/store";
import { RESOURCE_SUBSCRIPTION_MAX_TTL_MS } from "@/chat/events/tool-support";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";

export const watchTimerToolDefinition = zodToolDefinition({
  // The intent is stored for this Conversation's later Turns only.
  guardian: () => ({
    target: { ref: "timer in this Conversation", audience: "internal" },
  }),
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  description:
    "Wake this conversation once after a delay so you can check back later. Returns immediately. Timing is approximate. Use watchEvents instead when you can watch for the event.",
  inputSchema: z
    .object({
      after_ms: z
        .number()
        .int()
        .positive()
        .max(RESOURCE_SUBSCRIPTION_MAX_TTL_MS - 24 * 60 * 60 * 1000)
        .describe("Delay in milliseconds, up to 29 days."),
      intent: z
        .string()
        .trim()
        .min(1)
        .max(1000)
        .describe("What to do when the timer fires."),
    })
    .strict(),
  outputSchema: z
    .object({ id: z.string(), fires_at: z.string().datetime() })
    .strict(),
});

/** Create one heartbeat-backed Watch in the current Conversation. */
export function createWatchTimerTool(context: ToolRuntimeContext) {
  return zodTool({
    ...watchTimerToolDefinition,
    async execute(input, options) {
      if (!options.toolCallId)
        throw new Error("Timer creation requires a tool-call identity");
      // Only a user Turn passes its grants to the timer Turn.
      const creatorUserId =
        context.actor && context.actor.platform !== "system"
          ? context.actor.userId
          : undefined;
      const watch = await createTimerWatch(context.app, {
        afterMs: input.after_ms,
        intent: input.intent,
        conversationId: context.conversationId,
        creator: context.watchCreator,
        ...(creatorUserId ? { creatorUserId } : undefined),
        toolCallId: options.toolCallId,
      });
      return {
        id: watch.id,
        fires_at: new Date(watch.firesAtMs!).toISOString(),
      };
    },
  });
}
