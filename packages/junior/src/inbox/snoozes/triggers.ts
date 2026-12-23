import type { AppContext } from "@/app/context-types";
import type { BaseContext } from "@/base-context";
import {
  eventMatches,
  type Event,
  type EventData,
} from "@sentry/junior-plugin-api";
import { and, eq, inArray } from "drizzle-orm";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import { updateTimerIndex, type TimerIndex } from "@/chat/events/timer-index";
import { mapBounded } from "@/fan-out";
import { INBOX_SUBJECT_KINDS, subjectTodo } from "@/inbox/subjects";
import { dismissOpenInboxItems } from "@/inbox/store";
import { pushInboxSnoozeWakes } from "@/chat/notifications/inbox-item-push";
import { setTodoStatusByUser } from "@/chat/todos/store";
import type { JuniorDatabase } from "@/db/db";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import type { InboxSnoozeWakeReason } from "@/db/schema/inbox-snoozes";
import {
  listFiringInboxSnoozeTriggers,
  settleInboxSnoozes,
  SNOOZE_TIMER_EVENT_TYPE,
} from "./store";

const INBOX_SNOOZE_TIMER_INDEX: TimerIndex = {
  batchSize: 500,
  key: "junior:inbox-snoozes:due",
};

type SnoozeEvent = Pick<Event, "eventType" | "namespace"> & {
  data?: EventData | undefined;
  identifiers: readonly string[];
};

async function resolvedTodos(
  db: JuniorDatabase,
  resolved: readonly { inboxItemId: string; userId: string }[],
): Promise<
  { threadId: string; id: number; inboxItemId: string; userId: string }[]
> {
  if (resolved.length === 0) return [];
  const items = await db
    .select({
      id: juniorInboxItems.id,
      subjectId: juniorInboxItems.subjectId,
      subjectKind: juniorInboxItems.subjectKind,
    })
    .from(juniorInboxItems)
    .where(
      and(
        inArray(
          juniorInboxItems.id,
          resolved.map((row) => row.inboxItemId),
        ),
        eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.todo),
      ),
    );
  const todoOf = new Map(
    items.map((item) => [
      item.id,
      subjectTodo({ id: item.subjectId, kind: item.subjectKind }),
    ]),
  );
  return resolved.flatMap((row) => {
    const todo = todoOf.get(row.inboxItemId);
    return todo ? [{ ...todo, ...row }] : [];
  });
}

async function fireTriggers(
  app: Pick<
    AppContext,
    "apns" | "config" | "plugins" | "slackUsers" | "sql" | "state"
  >,
  event: SnoozeEvent,
  reason: InboxSnoozeWakeReason,
  nowMs: number,
): Promise<number> {
  const db = app.sql.db();
  const triggers = (
    await listFiringInboxSnoozeTriggers(db, {
      eventTypes: [event.eventType],
      identifiers: event.identifiers,
      namespace: event.namespace,
    })
  ).filter((trigger) => eventMatches(trigger.match ?? undefined, event.data));
  const resolving = new Map(
    triggers
      .filter((trigger) => trigger.outcome === "resolve")
      .map((trigger) => [trigger.snoozeId, trigger]),
  );
  const waking = new Set(
    triggers
      .filter((trigger) => !resolving.has(trigger.snoozeId))
      .map((trigger) => trigger.snoozeId),
  );
  if (resolving.size === 0 && waking.size === 0) {
    return 0;
  }
  const todos = await resolvedTodos(db, [...resolving.values()]);
  await mapBounded(todos, (todo) =>
    setTodoStatusByUser(app, app.sql, {
      assignedOnly: true,
      threadId: todo.threadId,
      id: todo.id,
      nowMs,
      status: "done",
      userId: todo.userId,
    }),
  );
  const todoItemIds = new Set(todos.map((todo) => todo.inboxItemId));
  const woken = await db.transaction(async (tx) => {
    const resolved = await settleInboxSnoozes(tx, {
      snoozeIds: [...resolving.keys()],
      state: "cancelled",
    });
    await dismissOpenInboxItems(tx, {
      ids: resolved
        .map((row) => row.inboxItemId)
        .filter((id) => !todoItemIds.has(id)),
      nowMs,
      reason: "A snooze trigger resolved it.",
    });
    return await settleInboxSnoozes(tx, {
      reason,
      snoozeIds: [...waking],
      state: "woken",
    });
  });
  await pushInboxSnoozeWakes(app, woken);
  return woken.length;
}

export async function fireInboxSnoozeTriggers(
  app: Pick<
    AppContext,
    "apns" | "config" | "plugins" | "slackUsers" | "sql" | "state"
  >,
  event: Event,
  nowMs = Date.now(),
): Promise<void> {
  await fireTriggers(
    app,
    {
      data: event.data,
      eventType: event.eventType,
      identifiers: [event.identifier],
      namespace: event.namespace,
    },
    {
      eventType: event.eventType,
      identifier: event.identifier,
      kind: "event",
      namespace: event.namespace,
    },
    nowMs,
  );
}

export async function hasInboxSnoozeMatch(
  db: JuniorDatabase,
  events: readonly Event[],
): Promise<boolean> {
  const namespaces = [...new Set(events.map((event) => event.namespace))];
  const matched = await mapBounded(namespaces, async (namespace) => {
    const group = events.filter((event) => event.namespace === namespace);
    const triggers = await listFiringInboxSnoozeTriggers(db, {
      eventTypes: [...new Set(group.map((event) => event.eventType))],
      identifiers: [...new Set(group.map((event) => event.identifier))],
      namespace,
    });
    return group.some((event) =>
      triggers.some(
        (trigger) =>
          trigger.eventType === event.eventType &&
          trigger.identifier === event.identifier &&
          eventMatches(trigger.match ?? undefined, event.data),
      ),
    );
  });
  return matched.some(Boolean);
}

export async function collectInboxSnoozeMatchKeys(
  db: JuniorDatabase,
  input: { eventTypes: string[]; identifiers: string[]; namespace: string },
): Promise<string[]> {
  const triggers = await listFiringInboxSnoozeTriggers(db, input);
  return [
    ...new Set(triggers.flatMap((trigger) => Object.keys(trigger.match ?? {}))),
  ];
}

export async function scheduleInboxSnoozeTimer(
  app: Pick<BaseContext, "config" | "state">,
  timerId: string,
  firesAtMs: number,
): Promise<void> {
  const state = app.state;
  await state.connect();
  await updateTimerIndex(state, INBOX_SNOOZE_TIMER_INDEX, {
    atMs: firesAtMs,
    id: timerId,
    kind: "add",
  });
}

export async function runInboxSnoozeTimers(
  app: Pick<
    AppContext,
    "apns" | "config" | "plugins" | "slackUsers" | "sql" | "state"
  >,
  nowMs: number,
): Promise<number> {
  const state = app.state;
  await state.connect();
  const timerIds = await updateTimerIndex(state, INBOX_SNOOZE_TIMER_INDEX, {
    kind: "claim",
    nowMs,
  });
  if (timerIds.length === 0) return 0;
  const woken = await fireTriggers(
    app,
    {
      eventType: SNOOZE_TIMER_EVENT_TYPE,
      identifiers: timerIds,
      namespace: CORE_EVENT_NAMESPACE,
    },
    { kind: "time" },
    nowMs,
  );
  await mapBounded(timerIds, (id) =>
    updateTimerIndex(state, INBOX_SNOOZE_TIMER_INDEX, {
      id,
      kind: "remove",
    }),
  );
  return woken;
}
