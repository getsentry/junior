import type { AppContext } from "@/app/context-types";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { ingestEvent } from "@/chat/events/ingest";
import { takeDueTimerWatches } from "@/chat/events/store";

/** Publish a bounded batch of due timers; the mailbox owns agent execution. */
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
    queue: ConversationWorkQueue;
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
      // Leave the claim for lease expiry. Other due timers can still deliver.
      errors.push(error);
    }
  }
  /* oxlint-enable no-await-in-loop */
  if (errors.length)
    throw new AggregateError(errors, "Timer Watch delivery failed");
}
