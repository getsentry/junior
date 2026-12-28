import type { BaseContext } from "@/base-context";
import type { User } from "@sentry/junior-plugin-api";
import { and, desc, eq, isNotNull, isNull, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { threadVisibleTo } from "@/threads/membership";
import { juniorThreads, juniorTodos } from "@/db/schema";
import { todoFuzzyTitle, todoSearchDocument } from "@/db/schema/todos";
import { rankSearchMatches, scoredSearchMatches } from "@/search/match-ranking";
import {
  fuzzyMatch,
  fuzzyRank,
  prefixMatch,
  prefixRank,
  SEARCH_RANK_WINDOW,
} from "@/search/text-match";
import type { TypedQuery } from "@/search/typed-query";
import { isOpenTodoStatus } from "@/db/schema/todo-status";
import type { TodoStatus } from "@/db/schema/todo-status";

export interface TodoSearchMatch {
  threadId: string;
  id: number;
  status: TodoStatus;
  title: string;
}

export async function searchTodosForViewer(
  app: Pick<BaseContext, "sql">,
  viewer: User,
  query: TypedQuery,
  limit: number,
): Promise<TodoSearchMatch[]> {
  const db = app.sql.db();
  const todos = juniorTodos;
  const thread = alias(juniorThreads, "todo_conversation");
  const candidates = db
    .select({ threadId: todos.threadId, id: todos.id })
    .from(todos)
    .innerJoin(thread, eq(thread.threadId, todos.threadId))
    .innerJoin(
      juniorThreads,
      and(
        eq(juniorThreads.threadId, thread.rootThreadId),
        eq(juniorThreads.rootThreadId, juniorThreads.threadId),
        isNull(juniorThreads.parentThreadId),
      ),
    )
    .where(
      and(
        or(
          prefixMatch(todoSearchDocument(todos), query),
          fuzzyMatch(todoFuzzyTitle(todos), query),
        ),
        or(
          isNotNull(thread.parentThreadId),
          eq(thread.rootThreadId, thread.threadId),
        ),
        threadVisibleTo(juniorThreads, viewer.id),
      ),
    )
    .orderBy(desc(todos.updatedAt), desc(todos.threadId), desc(todos.id))
    .limit(SEARCH_RANK_WINDOW)
    .as("todo_candidates");
  const todo = alias(juniorTodos, "todo");
  const document = todoSearchDocument(todo);
  const title = todoFuzzyTitle(todo);
  const rows = await db
    .select({
      threadId: todo.threadId,
      fuzzy: fuzzyRank(title, query),
      fuzzyMatched: fuzzyMatch(title, query),
      id: todo.id,
      lexical: prefixRank(document, query),
      lexicalMatched: prefixMatch(document, query),
      status: todo.status,
      title: todo.title,
      updatedAt: todo.updatedAt,
    })
    .from(candidates)
    .innerJoin(
      todo,
      and(eq(todo.threadId, candidates.threadId), eq(todo.id, candidates.id)),
    );
  const ranked = rankSearchMatches(
    scoredSearchMatches(rows, {
      fuzzy: (row) => (row.fuzzyMatched ? Number(row.fuzzy) : undefined),
      lexical: (row) => (row.lexicalMatched ? Number(row.lexical) : undefined),
    }),
    {
      key: (row) => `${row.threadId}:${row.id}`,
      tiebreak: (left, right) =>
        right.updatedAt.getTime() - left.updatedAt.getTime() ||
        right.threadId.localeCompare(left.threadId) ||
        right.id - left.id,
    },
  );
  return [
    ...ranked.filter((row) => isOpenTodoStatus(row.status)),
    ...ranked.filter((row) => !isOpenTodoStatus(row.status)),
  ]
    .slice(0, limit)
    .map(({ threadId, id, status, title }) => ({
      threadId,
      id,
      status,
      title,
    }));
}
