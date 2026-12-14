import { randomUUID } from "node:crypto";
import {
  and,
  eq,
  inArray,
  isNotNull,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { EventMatch } from "@sentry/junior-plugin-api";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema/threads";
import {
  juniorInboxSnoozes,
  juniorInboxSnoozeTriggers,
  type InboxSnoozeWakeReason,
} from "@/db/schema/inbox-snoozes";
import {
  juniorInboxItemThreads,
  juniorInboxItems,
} from "@/db/schema/inbox-items";
import { subqueries } from "@/db/subqueries";

export interface InboxSnoozeTriggerMatch {
  eventType: string;
  identifier: string;
  inboxItemId: string;
  match: EventMatch | null;
  outcome: "wake" | "resolve";
  snoozeId: string;
  userId: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SNOOZE_RETENTION_MS = 30 * DAY_MS;
const SNOOZE_RETENTION_LIMIT = 1000;

export const SNOOZE_TIMER_EVENT_TYPE = "timer.fired";

const linkRoot = alias(juniorThreads, "snooze_link_root");
const ownerRoot = alias(juniorThreads, "snooze_owner_root");
const itemLink = alias(juniorInboxItemThreads, "snooze_item_link");

function rowRootsOfItem(itemId: SQL | string) {
  return subqueries
    .select({
      root: sql<string>`coalesce(${linkRoot.rootConversationId}, ${itemLink.conversationId})`,
    })
    .from(itemLink)
    .leftJoin(linkRoot, eq(linkRoot.conversationId, itemLink.conversationId))
    .where(eq(itemLink.itemId, itemId));
}

export function inboxItemInRow(rootConversationId: string): SQL {
  return or(
    inArray(
      sql`${rootConversationId}`,
      rowRootsOfItem(sql`${juniorInboxItems.id}`),
    ),
    and(
      eq(juniorInboxItems.ownerKind, "conversation"),
      inArray(
        juniorInboxItems.ownerId,
        subqueries
          .select({ id: ownerRoot.conversationId })
          .from(ownerRoot)
          .where(
            or(
              eq(ownerRoot.conversationId, rootConversationId),
              eq(ownerRoot.rootConversationId, rootConversationId),
            ),
          ),
      ),
    ),
  )!;
}

export function inboxItemSnoozedBy(userId: string): SQL {
  return sql`exists (select 1 from ${juniorInboxSnoozes} where ${juniorInboxSnoozes.userId} = ${userId} and ${juniorInboxSnoozes.inboxItemId} = ${juniorInboxItems.id} and ${juniorInboxSnoozes.state} = 'snoozed')`;
}

export function inboxSnoozesVersion(userId: string): SQL<string> {
  return sql<string>`(select concat_ws(':', count(*), max(${juniorInboxSnoozes.createdAt})) from ${juniorInboxSnoozes} where ${juniorInboxSnoozes.userId} = ${userId} and ${juniorInboxSnoozes.state} = 'snoozed')`;
}

async function lockUserSnoozes(
  tx: Pick<JuniorDatabase, "execute">,
  userId: string,
): Promise<void> {
  const lockKey = `junior:inbox-snooze:${userId}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
}

export interface InboxSnoozeTriggerInput {
  eventType: string;
  identifier: string;
  namespace: string;
  outcome: "wake" | "resolve";
}

export function snoozeTimerId(wakeAtMs: number): string {
  return `inbox-snooze:${randomUUID()}:${wakeAtMs}`;
}

export function snoozeTimerWakeAtMs(timerId: string): number | undefined {
  const time = /^inbox-snooze:[^:]+:(\d+)$/.exec(timerId)?.[1];
  return time === undefined ? undefined : Number(time);
}

export function snoozeTimerTrigger(timerId: string): InboxSnoozeTriggerInput {
  return {
    eventType: SNOOZE_TIMER_EVENT_TYPE,
    identifier: timerId,
    namespace: CORE_EVENT_NAMESPACE,
    outcome: "wake",
  };
}

export async function snoozeInboxItems(
  db: JuniorDatabase,
  input: {
    items: readonly {
      inboxItemId: string;
      triggers: readonly InboxSnoozeTriggerInput[];
    }[];
    nowMs: number;
    userId: string;
  },
): Promise<string[]> {
  return db.transaction(async (tx) => {
    await lockUserSnoozes(tx, input.userId);
    const inboxItemIds = input.items.map((item) => item.inboxItemId);
    await tx
      .update(juniorInboxSnoozes)
      .set({ state: "cancelled" })
      .where(
        and(
          eq(juniorInboxSnoozes.userId, input.userId),
          inArray(juniorInboxSnoozes.inboxItemId, inboxItemIds),
          eq(juniorInboxSnoozes.state, "snoozed"),
        ),
      );
    await clearInboxWakeReasons(tx, { inboxItemIds, userId: input.userId });
    const snoozes = input.items.map((item) => ({
      createdAt: new Date(input.nowMs),
      id: randomUUID(),
      inboxItemId: item.inboxItemId,
      state: "snoozed" as const,
      userId: input.userId,
    }));
    await tx.insert(juniorInboxSnoozes).values(snoozes);
    const triggers = input.items.flatMap((item, index) =>
      item.triggers.map((trigger) => ({
        ...trigger,
        snoozeId: snoozes[index]!.id,
      })),
    );
    if (triggers.length > 0) {
      await tx.insert(juniorInboxSnoozeTriggers).values(triggers);
    }
    return snoozes.map((snooze) => snooze.id);
  });
}

export async function unsnoozeInboxRow(
  db: JuniorDatabase,
  input: ({ inboxItemId: string } | { rootConversationId: string }) & {
    userId: string;
  },
): Promise<void> {
  const items = subqueries
    .select({ id: juniorInboxItems.id })
    .from(juniorInboxItems)
    .where(
      "inboxItemId" in input
        ? eq(juniorInboxItems.id, input.inboxItemId)
        : inboxItemInRow(input.rootConversationId),
    );
  await db.transaction(async (tx) => {
    await lockUserSnoozes(tx, input.userId);
    await tx
      .update(juniorInboxSnoozes)
      .set({ state: "woken" })
      .where(
        and(
          eq(juniorInboxSnoozes.userId, input.userId),
          inArray(juniorInboxSnoozes.inboxItemId, items),
          eq(juniorInboxSnoozes.state, "snoozed"),
        ),
      );
  });
}

export async function listFiringInboxSnoozeTriggers(
  db: JuniorDatabase,
  input: {
    eventTypes: readonly string[];
    identifiers: readonly string[];
    namespace: string;
  },
): Promise<InboxSnoozeTriggerMatch[]> {
  if (input.identifiers.length === 0 || input.eventTypes.length === 0) {
    return [];
  }
  return db
    .select({
      eventType: juniorInboxSnoozeTriggers.eventType,
      identifier: juniorInboxSnoozeTriggers.identifier,
      inboxItemId: juniorInboxSnoozes.inboxItemId,
      match: juniorInboxSnoozeTriggers.match,
      outcome: juniorInboxSnoozeTriggers.outcome,
      snoozeId: juniorInboxSnoozeTriggers.snoozeId,
      userId: juniorInboxSnoozes.userId,
    })
    .from(juniorInboxSnoozeTriggers)
    .innerJoin(
      juniorInboxSnoozes,
      eq(juniorInboxSnoozes.id, juniorInboxSnoozeTriggers.snoozeId),
    )
    .where(
      and(
        eq(juniorInboxSnoozeTriggers.namespace, input.namespace),
        inArray(juniorInboxSnoozeTriggers.identifier, [...input.identifiers]),
        inArray(juniorInboxSnoozeTriggers.eventType, [...input.eventTypes]),
        eq(juniorInboxSnoozes.state, "snoozed"),
      ),
    );
}

export interface SettledInboxSnooze {
  inboxItemId: string;
  userId: string;
}

export async function settleInboxSnoozes(
  db: Pick<JuniorDatabase, "update">,
  input: { snoozeIds: readonly string[] } & (
    | { state: "cancelled" }
    | { reason: InboxSnoozeWakeReason; state: "woken" }
  ),
): Promise<SettledInboxSnooze[]> {
  if (input.snoozeIds.length === 0) return [];
  return await db
    .update(juniorInboxSnoozes)
    .set(
      input.state === "woken"
        ? { state: input.state, wakeReason: input.reason }
        : { state: input.state },
    )
    .where(
      and(
        inArray(juniorInboxSnoozes.id, [...input.snoozeIds]),
        eq(juniorInboxSnoozes.state, "snoozed"),
      ),
    )
    .returning({
      inboxItemId: juniorInboxSnoozes.inboxItemId,
      userId: juniorInboxSnoozes.userId,
    });
}

export async function clearInboxWakeReasons(
  db: Pick<JuniorDatabase, "update">,
  input: { inboxItemIds: readonly string[]; userId: string },
): Promise<void> {
  if (input.inboxItemIds.length === 0) return;
  await db
    .update(juniorInboxSnoozes)
    .set({ wakeReason: null })
    .where(
      and(
        eq(juniorInboxSnoozes.userId, input.userId),
        inArray(juniorInboxSnoozes.inboxItemId, [...input.inboxItemIds]),
        isNotNull(juniorInboxSnoozes.wakeReason),
      ),
    );
}

export interface ViewerInboxSnooze {
  createdAt: Date;
  triggers: InboxSnoozeTriggerInput[];
}

export async function readViewerInboxSnoozes(
  db: Pick<JuniorDatabase, "select">,
  input: { inboxItemIds: readonly string[]; userId: string },
): Promise<{
  snoozed: Map<string, ViewerInboxSnooze>;
  wakeReasons: Map<string, InboxSnoozeWakeReason>;
}> {
  const snoozed = new Map<string, ViewerInboxSnooze>();
  const wakeReasons = new Map<string, InboxSnoozeWakeReason>();
  if (input.inboxItemIds.length === 0) return { snoozed, wakeReasons };
  const rows = await db
    .select({
      createdAt: juniorInboxSnoozes.createdAt,
      inboxItemId: juniorInboxSnoozes.inboxItemId,
      state: juniorInboxSnoozes.state,
      trigger: {
        eventType: juniorInboxSnoozeTriggers.eventType,
        identifier: juniorInboxSnoozeTriggers.identifier,
        namespace: juniorInboxSnoozeTriggers.namespace,
        outcome: juniorInboxSnoozeTriggers.outcome,
      },
      wakeReason: juniorInboxSnoozes.wakeReason,
    })
    .from(juniorInboxSnoozes)
    .leftJoin(
      juniorInboxSnoozeTriggers,
      and(
        eq(juniorInboxSnoozeTriggers.snoozeId, juniorInboxSnoozes.id),
        eq(juniorInboxSnoozes.state, "snoozed"),
      ),
    )
    .where(
      and(
        eq(juniorInboxSnoozes.userId, input.userId),
        inArray(juniorInboxSnoozes.inboxItemId, [...input.inboxItemIds]),
        or(
          eq(juniorInboxSnoozes.state, "snoozed"),
          and(
            eq(juniorInboxSnoozes.state, "woken"),
            isNotNull(juniorInboxSnoozes.wakeReason),
          ),
        ),
      ),
    );
  for (const row of rows) {
    if (row.state === "snoozed") {
      const snooze = snoozed.get(row.inboxItemId) ?? {
        createdAt: row.createdAt,
        triggers: [],
      };
      if (row.trigger) snooze.triggers.push(row.trigger);
      snoozed.set(row.inboxItemId, snooze);
    } else if (row.wakeReason) wakeReasons.set(row.inboxItemId, row.wakeReason);
  }
  return { snoozed, wakeReasons };
}

export async function deleteExpiredInboxSnoozes(
  db: JuniorDatabase,
  nowMs: number,
): Promise<number> {
  const expired = db
    .select({ id: juniorInboxSnoozes.id })
    .from(juniorInboxSnoozes)
    .where(
      and(
        ne(juniorInboxSnoozes.state, "snoozed"),
        lt(juniorInboxSnoozes.createdAt, new Date(nowMs - SNOOZE_RETENTION_MS)),
      ),
    )
    .limit(SNOOZE_RETENTION_LIMIT);
  const rows = await db
    .delete(juniorInboxSnoozes)
    .where(inArray(juniorInboxSnoozes.id, expired))
    .returning({ id: juniorInboxSnoozes.id });
  return rows.length;
}
