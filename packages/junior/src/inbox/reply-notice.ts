import type { AppContext } from "@/app/context-types";
import { and, eq, gt, inArray, max, or, sql } from "drizzle-orm";
import { mapBounded } from "@/fan-out";
import { subqueries } from "@/db/subqueries";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreadEvents,
  juniorThreadReadPositions,
  juniorThreads,
  juniorIdentities,
  juniorInboxItems,
} from "@/db/schema";
import { inboxItemAssignedTo } from "./access";
import {
  getOpenInboxItemBySubject,
  insertInboxItem,
  ownerThreadId,
  updateInboxItemContent,
  type InboxItem,
  type InboxItemContent,
} from "./store";
import { closeInboxItem } from "./close";
import { INBOX_SUBJECT_KINDS } from "./subjects";

export async function upsertReplyNotice(
  app: Pick<AppContext, "plugins">,
  db: JuniorDatabase,
  input: {
    body: string;
    conversationId: string;
    nowMs: number;
    starterUserId: string;
    turnId: string;
  },
): Promise<string> {
  const content: InboxItemContent = {
    assignedToEveryone: false,
    assigneeUserIds: [input.starterUserId],
    body: input.body,
    conversationIds: [input.conversationId],
    kind: "notice",
    subject: { id: input.conversationId, kind: INBOX_SUBJECT_KINDS.reply },
  };
  const open = await getOpenInboxItemBySubject(db, content.subject);
  if (open) {
    const updated = await updateInboxItemContent(db, {
      ...content,
      addedByTurnId: input.turnId,
      id: open.id,
      nowMs: input.nowMs,
    });
    if (updated) return open.id;
  }
  const inserted = await insertInboxItem(app, db, {
    ...content,
    addedByTurnId: input.turnId,
    nowMs: input.nowMs,
    owner: { id: input.conversationId, kind: "conversation" },
  });
  if (!inserted) {
    throw new Error(`Reply notice of ${input.conversationId} changed`);
  }
  return inserted.id;
}

export async function hasReadLatestReply(
  db: JuniorDatabase,
  conversationId: string,
  userId: string,
): Promise<boolean> {
  const [latest] = await db
    .select({ seq: max(juniorThreadEvents.seq) })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, conversationId),
        eq(juniorThreadEvents.type, "message"),
        sql`${juniorThreadEvents.payload}->>'role' = 'assistant'`,
      ),
    );
  const replySeq = latest?.seq;
  if (replySeq == null) return false;
  const [position] = await db
    .select({ lastReadSeq: juniorThreadReadPositions.lastReadSeq })
    .from(juniorThreadReadPositions)
    .where(
      and(
        eq(juniorThreadReadPositions.conversationId, conversationId),
        eq(juniorThreadReadPositions.userId, userId),
      ),
    )
    .limit(1);
  if (position && position.lastReadSeq >= replySeq) return true;
  const [later] = await db
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorThreadEvents.actorIdentityId),
    )
    .where(
      and(
        eq(juniorThreadEvents.conversationId, conversationId),
        eq(juniorThreadEvents.type, "message"),
        gt(juniorThreadEvents.seq, replySeq),
        eq(juniorIdentities.userId, userId),
      ),
    )
    .limit(1);
  return later !== undefined;
}

export async function closeReadReplyNotice(
  db: JuniorDatabase,
  input: { conversationId: string; nowMs: number; userId: string },
): Promise<void> {
  const notice = await openReplyNoticeId(db, input);
  if (!notice) return;
  if (!(await hasReadLatestReply(db, input.conversationId, input.userId))) {
    return;
  }
  await closeRead(db, notice, input);
}

export async function closeWaitingReplyNotice(
  db: JuniorDatabase,
  input: { conversationId: string; nowMs: number; userId: string },
): Promise<void> {
  const notice = await openReplyNoticeId(db, input);
  if (!notice) return;
  await closeInboxItem(db, {
    id: notice,
    nowMs: input.nowMs,
    reason: "Item waits on you",
    status: "done",
  });
}

export async function closeHandledReplyNotices(
  db: JuniorDatabase,
  input: {
    item: Pick<InboxItem, "conversationIds" | "owner">;
    nowMs: number;
    userId: string;
  },
): Promise<void> {
  const owner = ownerThreadId(input.item);
  const ids = [
    ...new Set([...input.item.conversationIds, ...(owner ? [owner] : [])]),
  ];
  if (ids.length === 0) return;
  const roots = subqueries
    .select({ id: juniorThreads.rootConversationId })
    .from(juniorThreads)
    .where(inArray(juniorThreads.conversationId, ids));
  const notices = await db
    .select({ id: juniorInboxItems.id })
    .from(juniorInboxItems)
    .where(
      and(
        eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.reply),
        or(
          inArray(juniorInboxItems.subjectId, ids),
          inArray(juniorInboxItems.subjectId, roots),
        ),
        eq(juniorInboxItems.status, "open"),
        inboxItemAssignedTo(input.userId, ["open"]),
      ),
    );
  await mapBounded(notices, (notice) =>
    closeInboxItem(db, {
      closedByUserId: input.userId,
      id: notice.id,
      nowMs: input.nowMs,
      reason: "Item handled",
      status: "done",
    }),
  );
}

async function openReplyNoticeId(
  db: JuniorDatabase,
  input: { conversationId: string; userId: string },
): Promise<string | undefined> {
  const [notice] = await db
    .select({ id: juniorInboxItems.id })
    .from(juniorInboxItems)
    .where(
      and(
        eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.reply),
        eq(juniorInboxItems.subjectId, input.conversationId),
        eq(juniorInboxItems.status, "open"),
        inboxItemAssignedTo(input.userId, ["open"]),
      ),
    )
    .limit(1);
  return notice?.id;
}

async function closeRead(
  db: JuniorDatabase,
  id: string,
  input: { nowMs: number; userId: string },
): Promise<void> {
  await closeInboxItem(db, {
    closedByUserId: input.userId,
    id,
    nowMs: input.nowMs,
    reason: "Read",
    status: "done",
  });
}
