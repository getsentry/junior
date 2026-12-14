import { and, count, eq, not, sql, type SQL } from "drizzle-orm";
import { inboxItemOwnedByThread } from "@/inbox/owner";
import { inboxItemSnoozedBy, inboxSnoozesVersion } from "@/inbox/snoozes/store";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreads,
  juniorInboxItemThreads,
  juniorInboxItemHeads,
  juniorInboxItems,
  juniorQuestions,
} from "@/db/schema";
import { inboxItemNeedsUser } from "./access";
import {
  inboxItemRequest,
  inboxItemTitle,
  itemQuestion,
} from "./question-content";
import {
  inboxItemHead,
  inboxItemHeadColumns,
  inboxItemHeadline,
} from "./subject-heads";
import { INBOX_SUBJECT_KINDS, subjectKindPlugin } from "./subjects";

type WaitingItem = {
  plugin?: string;
  title: string;
};

export type WaitingThread = {
  threadId: string;
  items: WaitingItem[];
  waitingSince: string;
};

export function inboxItemNeedsUserNow(userId: string): SQL {
  return and(inboxItemNeedsUser(userId), not(inboxItemSnoozedBy(userId)))!;
}

export async function countInboxItemsNeedingUserBySubject(
  db: JuniorDatabase,
  userId: string,
): Promise<
  Array<{
    automations: number;
    decisions: number;
    subjectId: string;
    subjectKind: string;
    todos: number;
    total: number;
  }>
> {
  return await db
    .select({
      automations:
        sql<number>`count(*) filter (where ${eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.automation)})`.mapWith(
          Number,
        ),
      decisions:
        sql<number>`count(*) filter (where ${inboxItemRequest} -> 'fields' is not null)`.mapWith(
          Number,
        ),
      subjectId: juniorInboxItems.subjectId,
      subjectKind: juniorInboxItems.subjectKind,
      todos:
        sql<number>`count(*) filter (where ${eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.todo)})`.mapWith(
          Number,
        ),
      total: count(),
    })
    .from(juniorInboxItems)
    .leftJoin(juniorQuestions, itemQuestion)
    .where(inboxItemNeedsUserNow(userId))
    .groupBy(juniorInboxItems.subjectKind, juniorInboxItems.subjectId);
}

export function inboxItemsNeedingUserVersionQuery(
  db: JuniorDatabase,
  userId: string,
) {
  return db
    .select({
      version: sql<string>`concat_ws(':', count(*), max(${juniorInboxItems.updatedAt}), ${inboxSnoozesVersion(userId)})`,
    })
    .from(juniorInboxItems)
    .where(inboxItemNeedsUserNow(userId));
}

const waitingRootId =
  sql<string>`coalesce(${juniorThreads.rootConversationId}, ${juniorInboxItemThreads.conversationId})`.as(
    "waiting_root_id",
  );

function waitingTodoRootId() {
  return sql<string>`coalesce(${juniorThreads.rootConversationId}, ${juniorInboxItems.ownerId})`.as(
    "waiting_root_id",
  );
}

const itemHead = eq(juniorInboxItemHeads.itemId, juniorInboxItems.id);
const linkedItem = eq(juniorInboxItems.id, juniorInboxItemThreads.itemId);
const linkedThread = eq(
  juniorThreads.conversationId,
  juniorInboxItemThreads.conversationId,
);
const todoOwner = inboxItemOwnedByThread(juniorThreads.conversationId);

function waitingItemsQuery(db: JuniorDatabase, userId: string) {
  const columns = {
    createdAt: juniorInboxItems.createdAt,
    itemId: juniorInboxItems.id,
    subjectKind: juniorInboxItems.subjectKind,
    title: inboxItemTitle.as("title"),
    ...inboxItemHeadColumns,
  };
  return db
    .select({ conversationId: waitingRootId, ...columns })
    .from(juniorInboxItemThreads)
    .innerJoin(juniorInboxItems, linkedItem)
    .leftJoin(juniorQuestions, itemQuestion)
    .leftJoin(juniorInboxItemHeads, itemHead)
    .leftJoin(juniorThreads, linkedThread)
    .where(inboxItemNeedsUserNow(userId))
    .union(
      db
        .select({ conversationId: waitingTodoRootId(), ...columns })
        .from(juniorInboxItems)
        .leftJoin(juniorQuestions, itemQuestion)
        .leftJoin(juniorInboxItemHeads, itemHead)
        .leftJoin(juniorThreads, todoOwner)
        .where(
          and(
            inboxItemNeedsUserNow(userId),
            eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.todo),
          ),
        ),
    );
}

function waitingRootIdsQuery(db: JuniorDatabase, userId: string) {
  return db
    .select({ conversationId: waitingRootId })
    .from(juniorInboxItemThreads)
    .innerJoin(juniorInboxItems, linkedItem)
    .leftJoin(juniorThreads, linkedThread)
    .where(inboxItemNeedsUserNow(userId))
    .union(
      db
        .select({ conversationId: waitingTodoRootId() })
        .from(juniorInboxItems)
        .leftJoin(juniorThreads, todoOwner)
        .where(
          and(
            inboxItemNeedsUserNow(userId),
            eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.todo),
          ),
        ),
    );
}

export async function isThreadWaitingOnUser(
  db: JuniorDatabase,
  conversationId: string,
  userId: string,
): Promise<boolean> {
  const items = waitingRootIdsQuery(db, userId).as("waiting_items");
  const rows = await db
    .select({ conversationId: items.conversationId })
    .from(items)
    .where(eq(items.conversationId, conversationId))
    .limit(1);
  return rows.length > 0;
}

export async function listWaitingThreads(
  db: JuniorDatabase,
  userId: string,
): Promise<WaitingThread[]> {
  const rows = (await waitingItemsQuery(db, userId)).sort(
    (left, right) =>
      right.createdAt.getTime() - left.createdAt.getTime() ||
      right.itemId.localeCompare(left.itemId),
  );
  const waiting = new Map<string, WaitingThread>();
  for (const row of rows) {
    const plugin = subjectKindPlugin(row.subjectKind);
    const item = {
      title: inboxItemHeadline({ ...inboxItemHead(row), title: row.title }),
      ...(plugin ? { plugin } : undefined),
    };
    const current = waiting.get(row.conversationId);
    if (current) {
      current.items.push(item);
      current.waitingSince = row.createdAt.toISOString();
    } else
      waiting.set(row.conversationId, {
        threadId: row.conversationId,
        items: [item],
        waitingSince: row.createdAt.toISOString(),
      });
  }
  return [...waiting.values()].sort((left, right) =>
    left.threadId.localeCompare(right.threadId),
  );
}
