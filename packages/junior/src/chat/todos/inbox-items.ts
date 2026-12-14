import type { AppContext } from "@/app/context-types";
import { inboxItemOwnedByThread } from "@/inbox/owner";
import { and, eq, inArray } from "drizzle-orm";
import { threadAccessFromRows, readThreadAccessRows } from "@/threads/access";
import { threadIdsWithParticipantUser } from "@/threads/membership";
import {
  clearInboxItemDeliveries,
  deleteInboxItemDeliveries,
} from "@/inbox/deliveries";
import {
  insertInboxItem,
  updateInboxItemContent,
  type InboxItemContent,
} from "@/inbox/store";
import { closeInboxItem } from "@/inbox/close";
import { INBOX_SUBJECT_KINDS } from "@/inbox/subjects";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorInboxItemAssignees,
  juniorInboxItems,
  juniorTodos,
} from "@/db/schema";
import { isOpenTodoStatus } from "./types";

function todoSubjectId(conversationId: string, todoId: number): string {
  return `${conversationId}:${todoId}`;
}

type TodoRow = Pick<
  typeof juniorTodos.$inferSelect,
  "assigneeUserId" | "changedByUserId" | "id" | "notes" | "status"
>;

function closeReason(todo: TodoRow | undefined): string | undefined {
  if (!todo) return "The To-do was removed.";
  if (todo.status === "done") return undefined;
  if (todo.status === "dropped") return "The To-do was dropped.";
  return "The To-do is no longer assigned to you.";
}

export async function syncTodoInboxItems(
  app: Pick<AppContext, "plugins">,
  db: JuniorDatabase,
  args: { conversationId: string; nowMs: number },
): Promise<string[]> {
  const { conversationId, nowMs } = args;
  const todos = await db
    .select({
      assigneeUserId: juniorTodos.assigneeUserId,
      changedByUserId: juniorTodos.changedByUserId,
      id: juniorTodos.id,
      notes: juniorTodos.notes,
      status: juniorTodos.status,
    })
    .from(juniorTodos)
    .where(eq(juniorTodos.conversationId, conversationId));
  const openItems = await db
    .select({
      body: juniorInboxItems.body,
      id: juniorInboxItems.id,
      subjectId: juniorInboxItems.subjectId,
    })
    .from(juniorInboxItems)
    .where(
      and(
        inboxItemOwnedByThread(conversationId),
        eq(juniorInboxItems.status, "open"),
        eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.todo),
      ),
    );
  const assigneeOf = new Map(
    openItems.length === 0
      ? []
      : (
          await db
            .select({
              itemId: juniorInboxItemAssignees.itemId,
              userId: juniorInboxItemAssignees.userId,
            })
            .from(juniorInboxItemAssignees)
            .where(
              inArray(
                juniorInboxItemAssignees.itemId,
                openItems.map((item) => item.id),
              ),
            )
        ).map((row) => [row.itemId, row.userId]),
  );
  const itemByKey = new Map(openItems.map((item) => [item.subjectId, item]));
  const todoByKey = new Map(
    todos.map((todo) => [todoSubjectId(conversationId, todo.id), todo]),
  );

  const people = [
    ...new Set(
      todos.flatMap((todo) =>
        isOpenTodoStatus(todo.status) && todo.assigneeUserId
          ? [todo.assigneeUserId]
          : [],
      ),
    ),
  ];
  const canSee = new Map<string, boolean>();
  const accessRows =
    people.length > 0 ? await readThreadAccessRows(db, [conversationId]) : [];
  const shown: string[] = [];
  /* oxlint-disable no-await-in-loop -- Reads share one transaction; a list has few people. */
  for (const userId of people) {
    const participantRoots = await threadIdsWithParticipantUser(
      db,
      accessRows.flatMap((row) => [
        row.conversationId,
        ...(row.rootConversationId ? [row.rootConversationId] : []),
      ]),
      userId,
    );
    const access = threadAccessFromRows(accessRows, participantRoots).get(
      conversationId,
    );
    canSee.set(userId, access?.canViewPrivateContent ?? false);
  }

  for (const [key, todo] of todoByKey) {
    const item = itemByKey.get(key);
    const userId =
      isOpenTodoStatus(todo.status) && todo.assigneeUserId
        ? todo.assigneeUserId
        : undefined;
    if (!userId || !canSee.get(userId)) {
      if (item) {
        await closeInboxItem(db, {
          id: item.id,
          nowMs,
          status: todo.status === "done" ? "done" : "dismissed",
          ...(todo.changedByUserId && !isOpenTodoStatus(todo.status)
            ? { closedByUserId: todo.changedByUserId }
            : undefined),
          reason: closeReason(todo),
        });
      }
      continue;
    }
    const content: InboxItemContent = {
      assignedToEveryone: false,
      assigneeUserIds: [userId],
      body: todo.notes ?? "",
      conversationIds: [],
      kind: "action",
      subject: { id: key, kind: INBOX_SUBJECT_KINDS.todo },
    };
    if (!item) {
      const inserted = await insertInboxItem(app, db, {
        ...content,
        nowMs,
        owner: { id: conversationId, kind: "conversation" },
      });
      if (inserted) shown.push(inserted.id);
    } else if (
      item.body !== content.body ||
      assigneeOf.get(item.id) !== userId
    ) {
      if (assigneeOf.get(item.id) !== userId) {
        await clearInboxItemDeliveries(db, [item.id], nowMs);
        await deleteInboxItemDeliveries(db, { itemId: item.id, userId });
      }
      await updateInboxItemContent(db, { ...content, id: item.id, nowMs });
      shown.push(item.id);
    }
  }
  for (const item of openItems) {
    if (todoByKey.has(item.subjectId)) continue;
    await closeInboxItem(db, {
      id: item.id,
      nowMs,
      reason: closeReason(undefined),
      status: "dismissed",
    });
  }
  /* oxlint-enable no-await-in-loop */
  return shown;
}
