/**
 * The join conditions from an Inbox item to the row of its subject, for
 * the queries that read an item's subject.
 */
import { and, eq, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { INBOX_SUBJECT_KINDS } from "./subjects";

/**
 * The code change of an item subject: the kind's plugin is its provider,
 * and the subject id is its provider id.
 */
export function subjectCodeChange(
  item: { subjectId: AnyPgColumn; subjectKind: AnyPgColumn },
  change: { provider: AnyPgColumn; providerId: AnyPgColumn },
): SQL {
  return and(
    eq(change.providerId, item.subjectId),
    eq(change.provider, sql`split_part(${item.subjectKind}, ':', 1)`),
  )!;
}

/** The question of a question item. */
export function subjectQuestion(
  item: { subjectId: AnyPgColumn; subjectKind: AnyPgColumn },
  question: { id: AnyPgColumn },
): SQL {
  return and(
    eq(item.subjectKind, INBOX_SUBJECT_KINDS.question),
    eq(question.id, item.subjectId),
  )!;
}

/**
 * The To-do of a To-do item. The item's owner is the To-do's
 * Conversation.
 */
export function subjectTodo(
  item: {
    ownerId: AnyPgColumn;
    subjectId: AnyPgColumn;
    subjectKind: AnyPgColumn;
  },
  todo: { conversationId: AnyPgColumn; id: AnyPgColumn },
): SQL {
  return and(
    eq(item.subjectKind, INBOX_SUBJECT_KINDS.todo),
    eq(todo.conversationId, item.ownerId),
    eq(item.subjectId, sql`${item.ownerId} || ':' || ${todo.id}`),
  )!;
}

/** The Automation of an Automation alert. */
export function subjectAutomation(
  item: { subjectId: AnyPgColumn; subjectKind: AnyPgColumn },
  automation: { id: AnyPgColumn },
): SQL {
  return and(
    eq(item.subjectKind, INBOX_SUBJECT_KINDS.automation),
    eq(automation.id, item.subjectId),
  )!;
}
