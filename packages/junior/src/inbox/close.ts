import { and, eq, inArray, sql } from "drizzle-orm";
import { nextDetailVersion } from "@/chat/conversations/sql/detail-version";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorConversations,
  juniorInboxItemDeliveries,
  juniorInboxItems,
  juniorQuestions,
} from "@/db/schema";
import { inboxItemOwnerConversationId } from "./owner";
import type { InboxItem, InboxItemAssignee } from "./store";
import { INBOX_SUBJECT_KINDS } from "./subjects";
import type { UserInputAnswer } from "./user-input-request";

/** How one close changes an open Inbox item. */
export interface InboxItemClose {
  action?: string;
  answer?: UserInputAnswer;
  /** The person who closed it. Unset when an agent closes it. */
  closedByUserId?: string;
  id: string;
  nowMs: number;
  reason?: string;
  status: "done" | "dismissed";
}

/**
 * Close one open Inbox item. Return false when the item was already closed,
 * so only the first close wins. One statement closes the item and its
 * question, clears its sent pushes, and moves the detail version of its
 * owner Conversation, so all of them commit together.
 */
export async function closeInboxItem(
  db: JuniorDatabase,
  input: InboxItemClose,
): Promise<boolean> {
  const now = new Date(input.nowMs);
  const closed = db.$with("closed_inbox_item").as(
    // oxlint-disable-next-line junior/touch-conversation-detail -- `detail` below bumps it in the same statement.
    db
      .update(juniorInboxItems)
      .set({
        // A question holds its own answer, who gave it, and when.
        answer: input.answer
          ? sql`case when ${juniorInboxItems.subjectKind} = ${INBOX_SUBJECT_KINDS.question} then null else ${JSON.stringify(input.answer)}::jsonb end`
          : null,
        closeAction: input.action ?? null,
        closeReason: input.reason ?? null,
        closedAt: now,
        closedByUserId: input.closedByUserId ?? null,
        status: input.status,
        updatedAt: now,
      })
      .where(
        and(
          eq(juniorInboxItems.id, input.id),
          eq(juniorInboxItems.status, "open"),
        ),
      )
      .returning({
        id: juniorInboxItems.id,
        ownerConversationId: inboxItemOwnerConversationId().as(
          "owner_conversation_id",
        ),
        subjectId: juniorInboxItems.subjectId,
        subjectKind: juniorInboxItems.subjectKind,
      }),
  );
  const question = db.$with("closed_inbox_item_question").as(
    db
      .update(juniorQuestions)
      .set({
        ...(input.answer
          ? {
              answer: input.answer,
              answeredAt: now,
              answeredByUserId: input.closedByUserId ?? null,
            }
          : undefined),
        closedAt: now,
        updatedAt: now,
      })
      .where(
        inArray(
          juniorQuestions.id,
          db
            .select({ id: closed.subjectId })
            .from(closed)
            .where(eq(closed.subjectKind, INBOX_SUBJECT_KINDS.question)),
        ),
      )
      .returning({ id: juniorQuestions.id }),
  );
  const pushes = db.$with("closed_inbox_item_pushes").as(
    db
      .update(juniorInboxItemDeliveries)
      .set({ status: "cleared", updatedAt: now })
      .where(
        and(
          inArray(
            juniorInboxItemDeliveries.itemId,
            db.select({ id: closed.id }).from(closed),
          ),
          eq(juniorInboxItemDeliveries.status, "sent"),
        ),
      )
      .returning({ itemId: juniorInboxItemDeliveries.itemId }),
  );
  const detail = db.$with("closed_inbox_item_detail").as(
    db
      .update(juniorConversations)
      .set({ detailVersion: nextDetailVersion })
      .where(
        inArray(
          juniorConversations.conversationId,
          db.select({ id: closed.ownerConversationId }).from(closed),
        ),
      )
      .returning({ conversationId: juniorConversations.conversationId }),
  );
  const rows = await db
    .with(closed, question, pushes, detail)
    .select({ id: closed.id })
    .from(closed);
  return rows.length > 0;
}

/**
 * Return `item` as the close that just won changed it, so the caller does
 * not read it again. `closedBy` is the person who closed it. A question
 * keeps its earlier answer when the close gives none; another item drops it.
 * Keep it the same as what `getInboxItem` reads after the close.
 */
export function closedInboxItem(
  item: InboxItem,
  close: Omit<InboxItemClose, "closedByUserId" | "id">,
  closedBy: InboxItemAssignee,
): InboxItem {
  const now = new Date(close.nowMs);
  const {
    answer: _answer,
    answeredBy: _answeredBy,
    closeAction: _closeAction,
    closeReason: _closeReason,
    ...rest
  } = item;
  const kept =
    item.subject.kind === INBOX_SUBJECT_KINDS.question && !close.answer
      ? {
          ...(item.answer ? { answer: item.answer } : undefined),
          ...(item.answeredBy ? { answeredBy: item.answeredBy } : undefined),
        }
      : undefined;
  return {
    ...rest,
    closedAt: now,
    closedBy,
    status: close.status,
    updatedAt: now,
    ...kept,
    ...(close.answer
      ? { answer: close.answer, answeredBy: closedBy }
      : undefined),
    ...(close.action ? { closeAction: close.action } : undefined),
    ...(close.reason ? { closeReason: close.reason } : undefined),
  };
}
