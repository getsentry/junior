import type { AppContext } from "@/app/context-types";
import { and, eq, ne } from "drizzle-orm";
import { AGENT_UPDATE_EVENT_TYPE } from "@/chat/child-agents/result-event-type";
import { deliverAgentUpdate } from "@/threads/agent-update-delivery";
import { updateEventKey } from "@/threads/watch-events";
import { getWatch, isQuietEvent, type Watch } from "@/chat/events/store";
import { mapBounded } from "@/fan-out";
import { logException } from "@/chat/logging";
import { createVercelThreadWorkQueue } from "@/chat/task-execution/vercel-queue";
import { juniorThreadEvents, juniorTurnOutbox } from "@/db/schema";
import { watchDestinationSchema } from "@/delivery/destination";
import { readAgentUpdate } from "@/turn-steps/agent-update";
import type { HostEngineContext } from "@/turn-steps/engine-context";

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
      createdAt: juniorThreadEvents.createdAt,
      payload: juniorThreadEvents.payload,
      type: juniorThreadEvents.type,
    })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, row.conversationId),
        eq(juniorThreadEvents.seq, row.eventSeq),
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
          nowMs: event.createdAt.getTime(),
          queue: createVercelThreadWorkQueue(app),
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
