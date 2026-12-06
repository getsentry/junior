// Delivery of an outbox row to a Watch: the agent update of the row's
// Conversation, which main's Watch delivery sends to the watcher with its
// access check. The watcher's input commits and wakes on its own, so this
// runs outside the stream's transaction. Two deliveries of one row send one
// input: the Watch's Event key dedupes it.
import type { AppContext } from "@/app/context-types";
import { and, eq, ne } from "drizzle-orm";
import { AGENT_UPDATE_EVENT_TYPE } from "@/chat/child-agents/result-event-type";
import { deliverAgentUpdate } from "@/chat/conversations/agent-update-delivery";
import { updateEventKey } from "@/chat/conversations/watch-events";
import { getWatch, isQuietEvent, type Watch } from "@/chat/events/store";
import { mapBounded } from "@/chat/fan-out";
import { logException } from "@/chat/logging";
import { createVercelConversationWorkQueue } from "@/chat/task-execution/vercel-queue";
import { juniorConversationEvents, juniorTurnOutbox } from "@/db/schema";
import { watchDestinationSchema } from "@/delivery/destination";
import { readAgentUpdate } from "@/turn-steps/agent-update";
import type { HostEngineContext } from "@/turn-steps/engine-context";

/**
 * Sends the agent update of one outbox row to its Watch and settles the
 * row. As on main, the update already happened, so a failed send is logged
 * and fails only the row.
 */
export async function deliverToWatch(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  row: {
    rowId: string;
    conversationId: string;
    eventSeq: number;
    turnId: string;
    watchId: string;
  },
): Promise<void> {
  const db = executor.db();
  const [event] = await db
    .select({
      createdAt: juniorConversationEvents.createdAt,
      payload: juniorConversationEvents.payload,
      type: juniorConversationEvents.type,
    })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, row.conversationId),
        eq(juniorConversationEvents.seq, row.eventSeq),
      ),
    );
  const update =
    event && readAgentUpdate({ ...event.payload, type: event.type });
  let settled:
    | { state: "sent" | "skipped" }
    | { state: "failed"; error: string };
  if (!event || !update) {
    settled = { state: "failed", error: "The event is not an agent update" };
  } else {
    const watch = await getWatch(app, { id: row.watchId, state });
    if (!watch) {
      settled = { state: "skipped" };
    } else {
      try {
        await deliverAgentUpdate(app, {
          conversationId: row.conversationId,
          eventKey: updateEventKey(row.conversationId, {
            type: "turn",
            turnId: row.turnId,
          }),
          // As main, the Watch must be active when the Turn ended.
          nowMs: event.createdAt.getTime(),
          queue: createVercelConversationWorkQueue(app),
          state,
          update: { status: update.status, text: update.text },
          watches: [
            watch,
            ...(await turnSiblings(app, { executor, state }, row, watch)),
          ].map((each) => ({
            eventType: AGENT_UPDATE_EVENT_TYPE,
            watch: each,
          })),
        });
        settled = { state: "sent" };
      } catch (error) {
        logException(error, "conversation.watch.publish.failed", {
          "app.conversation.id": row.conversationId,
          "app.event.event_type": AGENT_UPDATE_EVENT_TYPE,
        });
        settled = {
          state: "failed",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  }
  const now = new Date();
  await db
    .update(juniorTurnOutbox)
    .set({
      state: settled.state,
      nextAttemptAt: null,
      updatedAt: now,
      ...(settled.state === "sent" ? { sentAt: now } : undefined),
      ...(settled.state === "failed" ? { error: settled.error } : undefined),
    })
    .where(
      and(
        eq(juniorTurnOutbox.id, row.rowId),
        eq(juniorTurnOutbox.state, "pending"),
      ),
    );
}

// The other Watches of a quiet Watch's Conversation that start a Turn for
// this update. deliverAgentUpdate adds no quiet note when one of them does,
// and their Event key dedupes the input that this sends again.
async function turnSiblings(
  app: Pick<AppContext, "state">,
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  row: { rowId: string; conversationId: string; eventSeq: number },
  watch: Watch,
): Promise<Watch[]> {
  if (!isQuietEvent(watch, AGENT_UPDATE_EVENT_TYPE)) return [];
  const rows = await executor
    .db()
    .select({ destination: juniorTurnOutbox.destination })
    .from(juniorTurnOutbox)
    .where(
      and(
        eq(juniorTurnOutbox.conversationId, row.conversationId),
        eq(juniorTurnOutbox.eventSeq, row.eventSeq),
        ne(juniorTurnOutbox.id, row.rowId),
      ),
    );
  const watchIds = rows.flatMap(({ destination }) => {
    const parsed = watchDestinationSchema.safeParse(destination);
    return parsed.success ? [parsed.data.watchId] : [];
  });
  const siblings = await mapBounded(watchIds, (id) =>
    getWatch(app, { id, state }),
  );
  return siblings.filter(
    (sibling): sibling is Watch =>
      sibling !== undefined &&
      sibling.conversationId === watch.conversationId &&
      !isQuietEvent(sibling, AGENT_UPDATE_EVENT_TYPE),
  );
}
