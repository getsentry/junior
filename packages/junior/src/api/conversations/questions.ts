import type { User } from "@sentry/junior-plugin-api";
import { and, desc, eq, getTableColumns, inArray } from "drizzle-orm";
import { loadConversationSlackTenantIds } from "@/chat/conversations/sql/event-actor";
import { inboxItemQuestion } from "@/chat/inbox-items/request";
import type { JuniorSqlExecutor } from "@/db/db";
import { juniorQuestions, juniorUsers } from "@/db/schema";
import { throwApiError } from "../http";
import { resolveMentions } from "../mentions";
import type { ConversationQuestionsReport } from "../schema/conversation-questions";
import { readConversationAccessFromSql } from "./access";

/**
 * Load the questions that agents asked in one Conversation, with their
 * answers, newest first. It reads only the requested ids, such as the asks
 * of the loaded transcript, so a long Conversation costs no more. Only a
 * viewer who can see the Conversation's private content reads them. Others
 * get the same 404 as a missing Conversation.
 */
export async function requireConversationQuestions(
  sql: JuniorSqlExecutor,
  conversationId: string,
  questionIds: readonly string[],
  viewer: User | undefined,
): Promise<ConversationQuestionsReport> {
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
  const mentions = await resolveMentions(
    sql,
    rows.map((row) => ({
      tenantId,
      texts: [row.title, row.body, inboxItemQuestion(row.request)?.question],
    })),
  );
  return {
    conversationId,
    questions: rows.map((row, index) => ({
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
      ...(row.closedAt ? { closedAt: row.closedAt.toISOString() } : undefined),
      ...(mentions[index]!.length > 0
        ? { mentions: mentions[index] }
        : undefined),
      ...(row.request ? { request: row.request } : undefined),
      ...(row.turnId ? { turnId: row.turnId } : undefined),
    })),
  };
}
