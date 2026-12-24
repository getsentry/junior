import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import { and, eq, ne } from "drizzle-orm";
import { AGENT_UPDATE_EVENT_TYPE } from "@/chat/events/agent-event-type";
import { deliverAgentUpdate } from "@/chat/child-agents/agent-update-delivery";
import { updateEventKey } from "@/chat/events/agent-events";
import { getWatch, isQuietEvent, type Watch } from "@/chat/events/store";
import { mapBounded } from "@/fan-out";
import { logException } from "@/chat/logging";
import { juniorThreadEvents, juniorTurnOutbox } from "@/db/schema";
import { watchDestinationSchema } from "@/chat/child-agents/update-destination";
import { readAgentUpdate } from "@/chat/child-agents/turn-update";
import type { HostEngineContext } from "@/turn-records/scheduling";

export async function deliverToWatch(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  row: {
    rowId: string;
    threadId: string;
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
        eq(juniorThreadEvents.threadId, row.threadId),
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
          threadId: row.threadId,
          eventKey: updateEventKey(row.threadId, {
            type: "turn",
            turnId: row.turnId,
          }),
          nowMs: event.createdAt.getTime(),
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
          "app.conversation.id": row.threadId,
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
  app: Pick<BaseContext, "state">,
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  row: { rowId: string; threadId: string; eventSeq: number },
  watch: Watch,
): Promise<Watch[]> {
  if (!isQuietEvent(watch, AGENT_UPDATE_EVENT_TYPE)) return [];
  const rows = await executor
    .db()
    .select({ destination: juniorTurnOutbox.destination })
    .from(juniorTurnOutbox)
    .where(
      and(
        eq(juniorTurnOutbox.threadId, row.threadId),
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
      sibling.threadId === watch.threadId &&
      !isQuietEvent(sibling, AGENT_UPDATE_EVENT_TYPE),
  );
}
