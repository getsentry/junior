import { and, eq, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { INBOX_SUBJECT_KINDS } from "@/inbox-items/subjects";

export function subjectCodeChange(
  item: { subjectId: AnyPgColumn; subjectKind: AnyPgColumn },
  change: { provider: AnyPgColumn; providerId: AnyPgColumn },
): SQL {
  return and(
    eq(change.providerId, item.subjectId),
    eq(change.provider, sql`split_part(${item.subjectKind}, ':', 1)`),
  )!;
}

export function subjectQuestion(
  item: { subjectId: AnyPgColumn; subjectKind: AnyPgColumn },
  question: { id: AnyPgColumn },
): SQL {
  return and(
    eq(item.subjectKind, INBOX_SUBJECT_KINDS.question),
    eq(question.id, item.subjectId),
  )!;
}

export function subjectTodo(
  item: {
    ownerId: AnyPgColumn;
    subjectId: AnyPgColumn;
    subjectKind: AnyPgColumn;
  },
  todo: { threadId: AnyPgColumn; id: AnyPgColumn },
): SQL {
  return and(
    eq(item.subjectKind, INBOX_SUBJECT_KINDS.todo),
    eq(todo.threadId, item.ownerId),
    eq(item.subjectId, sql`${item.ownerId} || ':' || ${todo.id}`),
  )!;
}

export function subjectAutomation(
  item: { subjectId: AnyPgColumn; subjectKind: AnyPgColumn },
  automation: { id: AnyPgColumn },
): SQL {
  return and(
    eq(item.subjectKind, INBOX_SUBJECT_KINDS.automation),
    eq(automation.id, item.subjectId),
  )!;
}
