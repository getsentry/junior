import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { User } from "@sentry/junior-plugin-api";
import { and, desc, eq, getTableColumns, inArray } from "drizzle-orm";
import { loadThreadSlackTenantIds } from "@/threads/sql/event-actor";
import {
  canActOnInboxItem,
  canAnswerInboxItem,
  isInboxItemForEveryone,
} from "@/inbox-items/access";
import { inboxItemQuestion } from "@/questions/request";
import { listOpenQuestionItems } from "@/inbox-items/store";
import { juniorQuestions, juniorUsers } from "@/db/schema";
import { throwApiError } from "@/operations/http";
import { resolveMentions } from "@/chat/identities/mentions";
import type { ThreadQuestionsReport } from "@/inbox/schema";
import { readThreadAccessFromSql } from "@/threads/access";

export async function requireThreadQuestions(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  threadId: string,
  questionIds: readonly string[],
  viewer: User | undefined,
): Promise<ThreadQuestionsReport> {
  const { sql } = app;
  const db = sql.db();
  const [access, rows, tenants] = await Promise.all([
    readThreadAccessFromSql(db, [threadId], viewer),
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
          eq(juniorQuestions.threadId, threadId),
          inArray(juniorQuestions.id, [...questionIds]),
        ),
      )
      .orderBy(desc(juniorQuestions.createdAt), desc(juniorQuestions.id)),
    loadThreadSlackTenantIds(sql, [threadId]),
  ]);
  if (!access.get(threadId)?.canViewPrivateContent) {
    throwApiError(404, "Thread not found.");
  }
  const tenantId = tenants.get(threadId);
  const waitingIds = rows.filter((row) => !row.closedAt).map((row) => row.id);
  const [mentions, openItems] = await Promise.all([
    resolveMentions(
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
    threadId,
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
