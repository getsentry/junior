import { and, desc, eq, gt, inArray, max } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import type { InboxItem } from "./store";
import { juniorInboxItemDeliveries, juniorInboxSnoozes } from "@/db/schema";

export type ShowInboxItem = (itemId: string, item?: InboxItem) => Promise<void>;

export type NotificationPause = "outside_hours" | "slack_paused";

export type InboxItemDeliverySkipReason =
  | NotificationPause
  | "slack_active"
  | "snoozed"
  | "taken";

const MAX_CLEARED_ITEMS = 20;

export async function listInboxItemPushUserIds(
  db: JuniorDatabase,
  itemId: string,
): Promise<Set<string>> {
  const rows = await db
    .select({ userId: juniorInboxItemDeliveries.userId })
    .from(juniorInboxItemDeliveries)
    .where(
      and(
        eq(juniorInboxItemDeliveries.itemId, itemId),
        eq(juniorInboxItemDeliveries.channel, "push"),
        eq(juniorInboxItemDeliveries.event, "created"),
      ),
    );
  return new Set(rows.map((row) => row.userId));
}

export async function resetInboxItemPushes(
  db: JuniorDatabase,
  input: { itemId: string; userIds: readonly string[] },
): Promise<void> {
  if (input.userIds.length === 0) return;
  await db
    .delete(juniorInboxItemDeliveries)
    .where(
      and(
        eq(juniorInboxItemDeliveries.itemId, input.itemId),
        inArray(juniorInboxItemDeliveries.userId, [...input.userIds]),
        eq(juniorInboxItemDeliveries.channel, "push"),
      ),
    );
}

export async function leaveInboxItem(
  db: JuniorDatabase,
  input: { itemId: string; nowMs: number; userIds: readonly string[] },
): Promise<void> {
  if (input.userIds.length === 0) return;
  const userIds = [...input.userIds];
  await db
    .update(juniorInboxSnoozes)
    .set({ state: "cancelled" })
    .where(
      and(
        eq(juniorInboxSnoozes.inboxItemId, input.itemId),
        inArray(juniorInboxSnoozes.userId, userIds),
        eq(juniorInboxSnoozes.state, "snoozed"),
      ),
    );
  await db
    .update(juniorInboxItemDeliveries)
    .set({ status: "cleared", updatedAt: new Date(input.nowMs) })
    .where(
      and(
        eq(juniorInboxItemDeliveries.itemId, input.itemId),
        inArray(juniorInboxItemDeliveries.userId, userIds),
        eq(juniorInboxItemDeliveries.status, "sent"),
      ),
    );
}

export async function claimInboxItemPush(
  db: JuniorDatabase,
  input: {
    itemId: string;
    nowMs: number;
    skipReason: InboxItemDeliverySkipReason | undefined;
    userId: string;
  },
): Promise<boolean> {
  const now = new Date(input.nowMs);
  const inserted = await db
    .insert(juniorInboxItemDeliveries)
    .values({
      channel: "push",
      createdAt: now,
      event: "created",
      itemId: input.itemId,
      skipReason: input.skipReason ?? null,
      status: input.skipReason ? "skipped" : "sent",
      updatedAt: now,
      userId: input.userId,
    })
    .onConflictDoNothing()
    .returning({ itemId: juniorInboxItemDeliveries.itemId });
  return inserted.length > 0;
}

export async function recordInboxItemSlackCard(
  db: JuniorDatabase,
  input: { itemId: string; nowMs: number; userIds: readonly string[] },
): Promise<Map<string, number>> {
  if (input.userIds.length === 0) return new Map();
  const now = new Date(input.nowMs);
  await db
    .insert(juniorInboxItemDeliveries)
    .values(
      input.userIds.map((userId) => ({
        channel: "slack" as const,
        createdAt: now,
        event: "created" as const,
        itemId: input.itemId,
        status: "sent" as const,
        updatedAt: now,
        userId,
      })),
    )
    .onConflictDoNothing();
  const rows = await db
    .select({
      createdAt: juniorInboxItemDeliveries.createdAt,
      userId: juniorInboxItemDeliveries.userId,
    })
    .from(juniorInboxItemDeliveries)
    .where(
      and(
        eq(juniorInboxItemDeliveries.itemId, input.itemId),
        eq(juniorInboxItemDeliveries.channel, "slack"),
        eq(juniorInboxItemDeliveries.event, "created"),
        inArray(juniorInboxItemDeliveries.userId, [...input.userIds]),
      ),
    );
  return new Map(rows.map((row) => [row.userId, row.createdAt.getTime()]));
}

export async function recordRepeatInboxItemPush(
  db: JuniorDatabase,
  input: {
    event: "reply" | "wake";
    itemId: string;
    nowMs: number;
    skipReason: InboxItemDeliverySkipReason | undefined;
    userId: string;
  },
): Promise<void> {
  const now = new Date(input.nowMs);
  const result = {
    skipReason: input.skipReason ?? null,
    status: input.skipReason ? ("skipped" as const) : ("sent" as const),
    updatedAt: now,
  };
  const insert = db.insert(juniorInboxItemDeliveries).values({
    ...result,
    channel: "push",
    createdAt: now,
    event: input.event,
    itemId: input.itemId,
    userId: input.userId,
  });
  if (input.skipReason) {
    await insert.onConflictDoNothing();
    return;
  }
  await insert.onConflictDoUpdate({
    target: [
      juniorInboxItemDeliveries.itemId,
      juniorInboxItemDeliveries.userId,
      juniorInboxItemDeliveries.channel,
      juniorInboxItemDeliveries.event,
    ],
    set: result,
  });
}

export async function clearInboxItemDeliveries(
  db: JuniorDatabase,
  itemIds: readonly string[],
  nowMs: number,
): Promise<void> {
  if (itemIds.length === 0) return;
  await db
    .update(juniorInboxItemDeliveries)
    .set({ status: "cleared", updatedAt: new Date(nowMs) })
    .where(
      and(
        inArray(juniorInboxItemDeliveries.itemId, [...itemIds]),
        eq(juniorInboxItemDeliveries.status, "sent"),
      ),
    );
}

export async function deleteInboxItemDeliveries(
  db: JuniorDatabase,
  input: { itemId: string; userId: string },
): Promise<void> {
  await db
    .delete(juniorInboxItemDeliveries)
    .where(
      and(
        eq(juniorInboxItemDeliveries.itemId, input.itemId),
        eq(juniorInboxItemDeliveries.userId, input.userId),
      ),
    );
}

export async function listClearedInboxItemPushes(
  db: JuniorDatabase,
  userId: string,
  sinceMs: number,
): Promise<string[]> {
  const rows = await db
    .select({ itemId: juniorInboxItemDeliveries.itemId })
    .from(juniorInboxItemDeliveries)
    .where(
      and(
        eq(juniorInboxItemDeliveries.userId, userId),
        eq(juniorInboxItemDeliveries.channel, "push"),
        eq(juniorInboxItemDeliveries.status, "cleared"),
        gt(juniorInboxItemDeliveries.updatedAt, new Date(sinceMs)),
      ),
    )
    .groupBy(juniorInboxItemDeliveries.itemId)
    .orderBy(desc(max(juniorInboxItemDeliveries.updatedAt)))
    .limit(MAX_CLEARED_ITEMS);
  return rows.map((row) => row.itemId);
}
