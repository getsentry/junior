import * as z from "zod";
import { setSpanAttributes } from "@/chat/logging";
import { createTimerWatch, getTimerWatch } from "@/chat/events/store";
import { RESOURCE_SUBSCRIPTION_MAX_TTL_MS } from "@/chat/events/tool-support";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { readLastMessageAtMs } from "@/threads/sql/last-message";

// A timer Turn that sets the next timer and leaves no Message that a reader
// would notice is a quiet wake. Agents poll with timers despite the pointer
// to watchEvents, so code bounds a chain of quiet wakes: after 2, each delay
// at least doubles, up to 4 hours, and after 12 no timer is set.
const QUIET_WAKES_BEFORE_BACKOFF = 2;
const QUIET_WAKE_LIMIT = 12;
const MAX_BACKOFF_MS = 4 * 60 * 60 * 1000;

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
    .object({
      id: z.string(),
      fires_at: z.string().datetime(),
      note: z.string().optional(),
    })
    .strict(),
});

/**
 * Read the chain of the timer that started this Turn: the quiet wakes before
 * this one, and that timer's delay. A Message that a reader would notice
 * since that timer was set starts a new chain. Undefined when no timer
 * started this Turn.
 */
async function readTimerChain(
  context: ToolRuntimeContext,
): Promise<{ quietWakes: number; lastAfterMs: number } | undefined> {
  const { source } = context;
  if (
    source.kind !== "event" ||
    source.namespace !== "junior" ||
    source.eventType !== "timer.fired"
  ) {
    return undefined;
  }
  const fired = await getTimerWatch(context.app, {
    conversationId: context.conversationId,
    identifier: source.identifier,
  });
  if (fired?.firesAtMs === undefined) return undefined;
  const lastMessageAtMs = await readLastMessageAtMs(
    context.app.sql,
    context.conversationId,
  );
  return {
    quietWakes:
      lastMessageAtMs !== undefined && lastMessageAtMs >= fired.createdAtMs
        ? 0
        : (fired.quietWakes ?? 0),
    lastAfterMs: fired.firesAtMs - fired.createdAtMs,
  };
}

function minutes(ms: number): string {
  return `${Math.round(ms / 60_000)} minutes`;
}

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
      const chain = await readTimerChain(context);
      const quietWakes = chain?.quietWakes ?? 0;
      setSpanAttributes({ "app.timer.quiet_wakes": quietWakes });
      if (quietWakes >= QUIET_WAKE_LIMIT) {
        throw new ToolInputError(
          `The last ${quietWakes} wakes of this timer chain left no reply or new message, so no timer was set. Use watchEvents if an Event marks the change, or ask the person whether to keep checking.`,
          { reason: "timer_quiet_wake_limit" },
        );
      }
      const afterMs =
        chain && quietWakes >= QUIET_WAKES_BEFORE_BACKOFF
          ? Math.max(
              input.after_ms,
              Math.min(2 * chain.lastAfterMs, MAX_BACKOFF_MS),
            )
          : input.after_ms;
      const watch = await createTimerWatch(context.app, {
        afterMs,
        intent: input.intent,
        // This wake counts as quiet until a Message that a reader would
        // notice, which the next wake checks for.
        ...(chain ? { quietWakes: quietWakes + 1 } : undefined),
        conversationId: context.conversationId,
        creator: context.watchCreator,
        ...(creatorUserId ? { creatorUserId } : undefined),
        toolCallId: options.toolCallId,
      });
      // A replay returns the stored timer, so read the result from it.
      const savedAfterMs = watch.firesAtMs! - watch.createdAtMs;
      setSpanAttributes({
        "app.timer.backoff_ms": Math.max(0, savedAfterMs - input.after_ms),
      });
      return {
        id: watch.id,
        fires_at: new Date(watch.firesAtMs!).toISOString(),
        ...(savedAfterMs > input.after_ms
          ? {
              note: `The last ${(watch.quietWakes ?? 1) - 1} wakes of this timer chain left no reply or new message, so the delay was raised to ${minutes(savedAfterMs)}. Use watchEvents if an Event marks the change.`,
            }
          : undefined),
      };
    },
  });
}
