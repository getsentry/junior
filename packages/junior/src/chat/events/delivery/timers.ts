import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import { ingestEvent } from "@/chat/events/delivery/ingest";
import { takeDueTimerWatches } from "@/chat/events/store";
import { SYSTEM_AUTHOR } from "@/chat/identities/trust";

export async function runTimerWatchHeartbeat(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  args: {
    nowMs: number;
  },
): Promise<void> {
  const errors: unknown[] = [];
  /* oxlint-disable no-await-in-loop -- Ingest dispatches take an index lock that does not wait. */
  for (const watch of await takeDueTimerWatches(app, args.nowMs)) {
    try {
      await ingestEvent(
        app,
        {
          namespace: "junior",
          identifier: watch.identifier,
          eventType: "timer.fired",
          eventKey: `timer:${watch.id}`,
          occurredAtMs: watch.firesAtMs,
          terminal: true,
          trustedSummary: "Timer elapsed.",
        },
        { author: SYSTEM_AUTHOR, nowMs: args.nowMs },
      );
    } catch (error) {
      errors.push(error);
    }
  }
  /* oxlint-enable no-await-in-loop */
  if (errors.length)
    throw new AggregateError(errors, "Timer Watch delivery failed");
}
