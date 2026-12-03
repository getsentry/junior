import type { AppContext } from "@/app/context-types";
import type { User } from "@sentry/junior-plugin-api";
import { and, desc, eq, getTableColumns, inArray } from "drizzle-orm";
import { loadConversationSlackTenantIds } from "@/chat/conversations/sql/event-actor";
import {
  canActOnInboxItem,
  canAnswerInboxItem,
  isInboxItemForEveryone,
} from "@/chat/inbox-items/access";
import { inboxItemQuestion } from "@/chat/inbox-items/request";
import { listOpenQuestionItems } from "@/chat/inbox-items/store";
import { juniorQuestions, juniorUsers } from "@/db/schema";
import { throwApiError } from "../http";
import { resolveMentions } from "../mentions";
import type { ConversationQuestionsReport } from "../schema/conversation-questions";
import { readConversationAccessFromSql } from "./access";

/**
 * Load the requested questions of one Conversation, newest first, with
 * their answers and the viewer's rights on each waiting one. It reads only
 * those ids, such as the loaded transcript's asks, so a long Conversation
 * costs no more. A viewer who cannot see its private content gets the same
 * 404 as a missing Conversation.
 */
export async function requireConversationQuestions(
  app: Pick<AppContext, "config" | "plugins" | "slackUsers" | "sql" | "state">,
  conversationId: string,
  questionIds: readonly string[],
  viewer: User | undefined,
): Promise<ConversationQuestionsReport> {
  const { sql } = app;
  const db = sql.db();
  const [access, rows, tenants] = await Promise.all([
    readConversationAccessFromSql(db, [conversationId], viewer),
    db
      .select({
        ...getTableColumns(juniorQuestions),
        answeredBy: {
          displayName: juniorUsers.displayName,
          email: juniorUsers.primaryEmail,
          userId: juniorUsers.id,
        },
      })
      .from(juniorQuestions)
      .leftJoin(
        juniorUsers,
        eq(juniorUsers.id, juniorQuestions.answeredByUserId),
      )
      .where(
        and(
          eq(juniorQuestions.conversationId, conversationId),
          inArray(juniorQuestions.id, [...questionIds]),
        ),
      )
      .orderBy(desc(juniorQuestions.createdAt), desc(juniorQuestions.id)),
    loadConversationSlackTenantIds(sql, [conversationId]),
  ]);
  if (!access.get(conversationId)?.canViewPrivateContent) {
    throwApiError(404, "Conversation not found.");
  }
  const tenantId = tenants.get(conversationId);
  // Only a waiting question has rights, so a read of closed ones reads no
  // items.
  const waitingIds = rows.filter((row) => !row.closedAt).map((row) => row.id);
  const [mentions, openItems] = await Promise.all([
    resolveMentions(
      app,
      sql,
      rows.map((row) => ({
        tenantId,
        texts: [row.title, row.body, inboxItemQuestion(row.request)?.question],
      })),
    ),
    viewer && waitingIds.length > 0
      ? listOpenQuestionItems(db, waitingIds)
      : [],
  ]);
  const openItemByQuestion = new Map(
    openItems.map((item) => [item.subject.id, item]),
  );
  return {
    conversationId,
    questions: rows.map((row, index) => {
      const item = openItemByQuestion.get(row.id);
      return {
        body: row.body,
        createdAt: row.createdAt.toISOString(),
        id: row.id,
        title: row.title,
        updatedAt: row.updatedAt.toISOString(),
        ...(row.answer ? { answer: row.answer } : undefined),
        ...(row.answeredAt
          ? { answeredAt: row.answeredAt.toISOString() }
          : undefined),
        ...(row.answeredBy
          ? {
              answeredBy: {
                email: row.answeredBy.email,
                userId: row.answeredBy.userId,
                ...(row.answeredBy.displayName
                  ? { displayName: row.answeredBy.displayName }
                  : undefined),
              },
            }
          : undefined),
        ...(row.closedAt
          ? { closedAt: row.closedAt.toISOString() }
          : undefined),
        ...(mentions[index]!.length > 0
          ? { mentions: mentions[index] }
          : undefined),
        ...(row.request ? { request: row.request } : undefined),
        ...(row.turnId ? { turnId: row.turnId } : undefined),
        ...(item && viewer
          ? {
              assignedToEveryone: isInboxItemForEveryone(item),
              canAct: canActOnInboxItem(item, viewer.id),
              canAnswer: canAnswerInboxItem(app, item, viewer.id),
            }
          : undefined),
      };
    }),
  };
}
