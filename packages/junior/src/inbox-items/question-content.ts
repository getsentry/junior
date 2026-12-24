import { and, eq, sql } from "drizzle-orm";
import { juniorInboxItems, juniorQuestions } from "@/db/schema";
import type {
  InboxItemNoticeRequest,
  InboxItemRequest,
} from "@/questions/request";
import { INBOX_SUBJECT_KINDS } from "@/inbox-items/subjects";

export const itemQuestion = and(
  eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.question),
  eq(juniorQuestions.id, juniorInboxItems.subjectId),
)!;

export const inboxItemTitle = sql<string>`coalesce(${juniorQuestions.title}, '')`;

export const inboxItemBody = sql<string>`coalesce(${juniorQuestions.body}, ${juniorInboxItems.body}, '')`;

export const inboxItemRequest = sql<
  InboxItemRequest | InboxItemNoticeRequest | null
>`coalesce(${juniorQuestions.request}, ${juniorInboxItems.request})`;
