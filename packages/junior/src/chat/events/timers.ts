import type { AppContext } from "@/app/context-types";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { ingestEvent } from "@/chat/events/ingest";
import { takeDueTimerWatches } from "@/chat/events/store";

export async function runTimerWatchHeartbeat(
  app: Pick<
    AppContext,
    | "config"
    | "plugins"
    | "queue"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    nowMs: number;
    queue: ThreadWorkQueue;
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
        args,
      );
    } catch (error) {
      errors.push(error);
    }
  }
  /* oxlint-enable no-await-in-loop */
  if (errors.length)
    throw new AggregateError(errors, "Timer Watch delivery failed");
}
