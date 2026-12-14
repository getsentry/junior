import { randomUUID } from "node:crypto";
import type { AppContext } from "@/app/context-types";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  lt,
  not,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { ProviderTenant } from "@/threads/access";
import { touchThreadDetail } from "@/threads/sql/detail-version";
import { inboxItemSnoozedBy } from "@/inbox/snoozes/store";
import type { JuniorDatabase } from "@/db/db";
import type { InboxItemOwnerKind } from "@/db/schema/inbox-items";
import {
  InboxItemOwnerMismatchError,
  inboxItemOwnedByThread,
  inboxItemOwnedByThreads,
  inboxItemOwner,
  inboxItemOwnerThreadId,
  inboxItemTenantId,
  inboxItemTenantProvider,
  inboxItemVisibility,
  joinInboxItemOwner,
  subjectOwnerId,
} from "@/inbox/owner";
import {
  juniorAutomationRuns,
  juniorAutomations,
  juniorCodeChanges,
  juniorInboxItemAssignees,
  juniorInboxItemThreads,
  juniorInboxItems,
  juniorQuestions,
  juniorTodos,
} from "@/db/schema";
import type { UserInputAnswer } from "@/inbox/user-input-request";
import {
  inboxItemAddedByAnyAutomation,
  inboxItemAddedByAutomation,
  inboxItemAssignedTo,
  inboxItemForUser,
  inboxItemLinkedTo,
  inboxItemNeedsUser,
  inboxItemVisibleTo,
  type InboxItemReader,
} from "./access";
import { claimInboxItemPush, clearInboxItemDeliveries } from "./deliveries";
import { readItemLinks, type ItemLinks } from "./item-links";
import { readItemUsers, readUsersOfItem } from "./item-users";
import { automationSearchDocument } from "@/db/schema/automations";
import { codeChangeSearchDocument } from "@/db/schema/code";
import { todoSearchDocument } from "@/db/schema/todos";
import { subqueries } from "@/db/subqueries";
import { prefixMatch } from "@/search/text-match";
import { parseTypedQuery } from "@/search/typed-query";
import { readInboxItemHeads } from "./subject-heads";
import { closeItemQuestions } from "./question-close";
import type { InboxItemNoticeRequest, InboxItemRequest } from "./request";
import {
  inboxItemBody,
  inboxItemTitle,
  itemQuestion,
} from "./question-content";
import type { InboxItemFilters } from "./search-filters";
import { INBOX_SUBJECT_KINDS, type InboxItemSubject } from "./subjects";

export type { InboxItemSubject } from "./subjects";

type InboxItemKind = "notice" | "action";

export const INBOX_ITEM_REPLIED_REASON = "Replied in thread";
export type InboxItemStatus = "open" | "done" | "dismissed";
export type InboxItemVisibility = "public" | "private";

export interface InboxItemAssignee {
  avatarUrl?: string;
  displayName?: string;
  email: string;
  userId: string;
}

export interface InboxItemOwner {
  id: string;
  kind: InboxItemOwnerKind;
}

export function ownerThreadId(
  item: Pick<InboxItem, "owner">,
): string | undefined {
  return item.owner.kind === "conversation" ? item.owner.id : undefined;
}

function ownerThreadIds(
  owners: readonly { ownerConversationId: string | null }[],
): string[] {
  return [
    ...new Set(
      owners.flatMap((owner) =>
        owner.ownerConversationId ? [owner.ownerConversationId] : [],
      ),
    ),
  ];
}

function ownerColumns() {
  return { ownerConversationId: inboxItemOwnerThreadId() };
}

export interface InboxItem {
  addedByTurnId?: string;
  answer?: UserInputAnswer;
  assignedToEveryone: boolean;
  assignees: InboxItemAssignee[];
  addedByAutomationId?: string;
  answeredBy?: InboxItemAssignee;
  closeAction?: string;
  closeReason?: string;
  closedAt?: Date;
  closedBy?: InboxItemAssignee;
  conversationIds: string[];
  createdAt: Date;
  ownerRootConversationId?: string | null;
  id: string;
  kind: InboxItemKind;
  owner: InboxItemOwner;
  request?: InboxItemRequest | InboxItemNoticeRequest;
  status: InboxItemStatus;
  subject: InboxItemSubject;
  tenant?: ProviderTenant;
  title: string;
  ask?: string;
  subjectName?: string;
  body: string;
  updatedAt: Date;
  visibility: InboxItemVisibility;
}

export interface InboxItemContent {
  assignedToEveryone: boolean;
  assigneeUserIds: string[];
  body: string;
  conversationIds: string[];
  kind: InboxItemKind;
  request?: InboxItemRequest | InboxItemNoticeRequest;
  subject: InboxItemSubject;
  title?: string;
}

interface ItemRow {
  addedByAutomationId: string | null;
  item: typeof juniorInboxItems.$inferSelect;
  owner: {
    id: string;
    kind: InboxItemOwnerKind;
    tenantId: string | null;
    tenantProvider: string | null;
    visibility: InboxItemVisibility;
  };
  question: typeof juniorQuestions.$inferSelect | null;
}

function itemRowFields() {
  return {
    addedByAutomationId: juniorAutomationRuns.automationId,
    item: juniorInboxItems,
    owner: {
      id: juniorInboxItems.ownerId,
      kind: juniorInboxItems.ownerKind,
      tenantId: inboxItemTenantId(),
      tenantProvider: inboxItemTenantProvider(),
      visibility: inboxItemVisibility(),
    },
    question: juniorQuestions,
  };
}

function ownerRun(): SQL {
  return inboxItemOwnedByThread(juniorAutomationRuns.conversationId);
}

function selectItemRows(db: JuniorDatabase) {
  return joinInboxItemOwner(
    db
      .select(itemRowFields())
      .from(juniorInboxItems)
      .leftJoin(juniorAutomationRuns, ownerRun())
      .leftJoin(juniorQuestions, itemQuestion)
      .$dynamic(),
  );
}

type ItemReads = { links: ItemLinks; users: Map<string, InboxItemAssignee> };

async function hydrate(
  db: JuniorDatabase,
  itemRows: readonly ItemRow[],
  reads?: ItemReads,
): Promise<InboxItem[]> {
  if (itemRows.length === 0) return [];
  const rows = itemRows.map((row) => row.item);
  const ids = rows.map((row) => row.id);
  const readLinkUsers = async () => {
    const [assigneeRows, conversationRows] =
      reads?.links ?? (await readItemLinks(db, ids));
    const userIds = [
      ...assigneeRows.map((row) => row.userId),
      ...rows.flatMap((row) =>
        row.closedByUserId ? [row.closedByUserId] : [],
      ),
      ...itemRows.flatMap(({ question }) =>
        question?.answeredByUserId ? [question.answeredByUserId] : [],
      ),
    ];
    const known = reads?.users ?? new Map<string, InboxItemAssignee>();
    const missed = await readItemUsers(
      db,
      userIds.filter((id) => !known.has(id)),
    );
    const users = new Map([...known, ...missed]);
    return { assigneeRows, conversationRows, users };
  };
  const [{ assigneeRows, conversationRows, users }, heads] = await Promise.all([
    readLinkUsers(),
    readInboxItemHeads(
      db,
      rows.flatMap((row) =>
        row.subjectKind === INBOX_SUBJECT_KINDS.question ? [] : [row.id],
      ),
    ),
  ]);
  return rows.map((row, index) => {
    const { addedByAutomationId, owner, question } = itemRows[index]!;
    const content = question ?? row;
    const closedBy = row.closedByUserId
      ? users.get(row.closedByUserId)
      : undefined;
    const answeredByUserId = question
      ? question.answeredByUserId
      : content.answer && row.closedByUserId;
    const answeredBy = answeredByUserId
      ? users.get(answeredByUserId)
      : undefined;
    return {
      assignedToEveryone: row.assignedToEveryone,
      assignees: assigneeRows
        .filter((assignee) => assignee.itemId === row.id)
        .flatMap((assignee) => users.get(assignee.userId) ?? [])
        .sort((a, b) => a.email.localeCompare(b.email)),
      body: content.body ?? "",
      conversationIds: conversationRows
        .filter((link) => link.itemId === row.id)
        .map((link) => link.conversationId)
        .sort(),
      createdAt: row.createdAt,
      id: row.id,
      kind: row.kind,
      owner: { id: owner.id, kind: owner.kind },
      status: row.status,
      subject: { id: row.subjectId, kind: row.subjectKind },
      title: question?.title ?? "",
      ...heads.get(row.id),
      updatedAt: row.updatedAt,
      visibility: owner.visibility,
      ...(content.answer ? { answer: content.answer } : undefined),
      ...(answeredBy ? { answeredBy } : undefined),
      ...(row.addedByTurnId ? { addedByTurnId: row.addedByTurnId } : undefined),
      ...(addedByAutomationId ? { addedByAutomationId } : undefined),
      ...(row.closeAction ? { closeAction: row.closeAction } : undefined),
      ...(row.closeReason ? { closeReason: row.closeReason } : undefined),
      ...(row.closedAt ? { closedAt: row.closedAt } : undefined),
      ...(closedBy ? { closedBy } : undefined),
      ...(content.request ? { request: content.request } : undefined),
      ...(owner.tenantProvider && owner.tenantId
        ? {
            tenant: {
              provider: owner.tenantProvider,
              providerTenantId: owner.tenantId,
            },
          }
        : undefined),
    };
  });
}

function isQuestion(subject: InboxItemSubject): boolean {
  return subject.kind === INBOX_SUBJECT_KINDS.question;
}

function contentColumns(content: InboxItemContent) {
  const own = !isQuestion(content.subject);
  return {
    assignedToEveryone: content.assignedToEveryone,
    body: own ? content.body : null,
    kind: content.kind,
    request: own ? (content.request ?? null) : null,
    subjectId: content.subject.id,
    subjectKind: content.subject.kind,
  };
}

function questionColumns(content: InboxItemContent) {
  return {
    body: content.body,
    request: content.request ?? null,
    title: content.title ?? "",
  };
}

async function replaceLinks(
  db: JuniorDatabase,
  itemId: string,
  content: Pick<InboxItemContent, "assigneeUserIds" | "conversationIds">,
): Promise<void> {
  await db
    .delete(juniorInboxItemAssignees)
    .where(eq(juniorInboxItemAssignees.itemId, itemId));
  await db
    .delete(juniorInboxItemThreads)
    .where(eq(juniorInboxItemThreads.itemId, itemId));
  const userIds = [...new Set(content.assigneeUserIds)];
  if (userIds.length > 0) {
    await db
      .insert(juniorInboxItemAssignees)
      .values(userIds.map((userId) => ({ itemId, userId })));
  }
  const conversationIds = [...new Set(content.conversationIds)];
  if (conversationIds.length > 0) {
    await db
      .insert(juniorInboxItemThreads)
      .values(
        conversationIds.map((conversationId) => ({ itemId, conversationId })),
      );
  }
}

export async function getInboxItem(
  db: JuniorDatabase,
  id: string,
): Promise<InboxItem | undefined> {
  const [rows, links, users] = await Promise.all([
    selectItemRows(db).where(eq(juniorInboxItems.id, id)),
    readItemLinks(db, [id]),
    readUsersOfItem(db, id),
  ]);
  return (await hydrate(db, rows, { links, users }))[0];
}

export async function readLatestInboxItem(
  db: JuniorDatabase,
  item: InboxItem,
): Promise<InboxItem | undefined> {
  const [row] = await db
    .select({
      status: juniorInboxItems.status,
      updatedAt: juniorInboxItems.updatedAt,
    })
    .from(juniorInboxItems)
    .where(eq(juniorInboxItems.id, item.id))
    .limit(1);
  if (!row) return undefined;
  if (
    row.status === item.status &&
    row.updatedAt.getTime() === item.updatedAt.getTime()
  ) {
    return item;
  }
  return await getInboxItem(db, item.id);
}

export async function isInboxItemOpen(
  db: JuniorDatabase,
  id: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: juniorInboxItems.id })
    .from(juniorInboxItems)
    .where(
      and(eq(juniorInboxItems.id, id), eq(juniorInboxItems.status, "open")),
    )
    .limit(1);
  return rows.length > 0;
}

export async function listReplyActionItems(
  db: JuniorDatabase,
  conversationId: string,
): Promise<InboxItem[]> {
  const rows = await selectItemRows(db).where(
    and(
      inboxItemOwnedByThread(conversationId),
      eq(juniorInboxItems.kind, "action"),
      eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.question),
      or(
        eq(juniorInboxItems.status, "open"),
        eq(juniorInboxItems.closeReason, INBOX_ITEM_REPLIED_REASON),
      ),
    ),
  );
  return await hydrate(db, rows);
}

export async function getOpenInboxItemBySubject(
  db: JuniorDatabase,
  subject: InboxItemSubject,
): Promise<InboxItem | undefined> {
  const rows = await selectItemRows(db).where(
    and(subjectIs(subject), eq(juniorInboxItems.status, "open")),
  );
  return (await hydrate(db, rows))[0];
}

export async function listOpenQuestionItems(
  db: JuniorDatabase,
  questionIds: readonly string[],
): Promise<InboxItem[]> {
  const rows = await selectItemRows(db).where(
    and(
      eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.question),
      inArray(juniorInboxItems.subjectId, [...questionIds]),
      eq(juniorInboxItems.status, "open"),
    ),
  );
  return await hydrate(db, rows);
}

export async function listInboxItemsBySubject(
  db: JuniorDatabase,
  subject: InboxItemSubject,
): Promise<InboxItem[]> {
  const rows = await selectItemRows(db)
    .where(subjectIs(subject))
    .orderBy(desc(juniorInboxItems.createdAt), desc(juniorInboxItems.id));
  return await hydrate(db, rows);
}

function subjectIs(subject: InboxItemSubject): SQL | undefined {
  return and(
    eq(juniorInboxItems.subjectKind, subject.kind),
    eq(juniorInboxItems.subjectId, subject.id),
  );
}

export async function insertInboxItem(
  app: Pick<AppContext, "plugins">,
  db: JuniorDatabase,
  input: InboxItemContent & {
    addedByTurnId?: string;
    nowMs: number;
    owner: InboxItemOwner;
  },
): Promise<InboxItem | undefined> {
  const now = new Date(input.nowMs);
  const id = await db.transaction(async (tx) => {
    if (isQuestion(input.subject)) {
      if (input.owner.kind !== "conversation") {
        throw new Error("Only a Conversation asks a question");
      }
      const asked = await tx
        .insert(juniorQuestions)
        .values({
          ...questionColumns(input),
          conversationId: input.owner.id,
          createdAt: now,
          id: input.subject.id,
          turnId: input.addedByTurnId ?? null,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: juniorQuestions.id });
      if (!asked[0]) return undefined;
    }
    const inserted = await tx
      .insert(juniorInboxItems)
      .values({
        ...contentColumns(input),
        addedByTurnId: input.addedByTurnId ?? null,
        createdAt: now,
        id: randomUUID(),
        ownerId: input.owner.id,
        ownerKind: input.owner.kind,
        status: "open",
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: juniorInboxItems.id });
    if (!inserted[0]) return undefined;
    const [owned] = await tx
      .select({ ownerId: subjectOwnerId(app) })
      .from(juniorInboxItems)
      .where(eq(juniorInboxItems.id, inserted[0].id));
    if (owned?.ownerId !== input.owner.id) {
      throw new InboxItemOwnerMismatchError(
        `Inbox item subject ${input.subject.kind}:${input.subject.id} does not belong to ${input.owner.kind} ${input.owner.id}`,
      );
    }
    await replaceLinks(tx, inserted[0].id, input);
    if (input.owner.kind === "conversation") {
      await touchThreadDetail(tx, [input.owner.id]);
    }
    return inserted[0].id;
  });
  if (!id) return undefined;
  const item = await getInboxItem(db, id);
  if (!item) throw new Error(`Inbox item ${id} is missing after insert`);
  return item;
}

export async function updateInboxItemContent(
  db: JuniorDatabase,
  input: InboxItemContent & {
    addedByTurnId?: string;
    id: string;
    nowMs: number;
  },
): Promise<boolean> {
  return await db.transaction(async (tx) => {
    const open = await tx
      .select({ id: juniorInboxItems.id })
      .from(juniorInboxItems)
      .where(
        and(
          eq(juniorInboxItems.id, input.id),
          eq(juniorInboxItems.status, "open"),
        ),
      )
      .for("update");
    if (!open[0]) return false;
    if (isQuestion(input.subject)) {
      await tx
        .update(juniorQuestions)
        .set({
          ...questionColumns(input),
          updatedAt: new Date(input.nowMs),
          ...(input.addedByTurnId
            ? { turnId: input.addedByTurnId }
            : undefined),
        })
        .where(eq(juniorQuestions.id, input.subject.id));
    }
    const updated = await tx
      .update(juniorInboxItems)
      .set({
        ...contentColumns(input),
        updatedAt: new Date(input.nowMs),
        ...(input.addedByTurnId
          ? { addedByTurnId: input.addedByTurnId }
          : undefined),
      })
      .where(
        and(
          eq(juniorInboxItems.id, input.id),
          eq(juniorInboxItems.status, "open"),
        ),
      )
      .returning({ ...ownerColumns(), id: juniorInboxItems.id });
    if (!updated[0]) return false;
    await replaceLinks(tx, updated[0].id, input);
    await touchThreadDetail(tx, ownerThreadIds(updated));
    return true;
  });
}

export async function dismissOpenInboxItems(
  db: JuniorDatabase,
  input: { nowMs: number; reason: string } & (
    | { ownerConversationIds: readonly string[] }
    | { automationId: string }
    | { ids: readonly string[] }
  ),
): Promise<void> {
  if ("ids" in input && input.ids.length === 0) return;
  const now = new Date(input.nowMs);
  const dismissed = await db
    .update(juniorInboxItems)
    .set({
      closeReason: input.reason,
      closedAt: now,
      status: "dismissed",
      updatedAt: now,
    })
    .where(
      and(
        eq(juniorInboxItems.status, "open"),
        "ids" in input
          ? inArray(juniorInboxItems.id, [...input.ids])
          : "automationId" in input
            ? inboxItemAddedByAutomation(input.automationId)
            : and(
                inboxItemOwnedByThreads(input.ownerConversationIds),
                not(inboxItemAddedByAnyAutomation()),
              ),
      ),
    )
    .returning({
      ...ownerColumns(),
      id: juniorInboxItems.id,
      subjectId: juniorInboxItems.subjectId,
      subjectKind: juniorInboxItems.subjectKind,
    });
  await closeItemQuestions(db, dismissed, now);
  await clearInboxItemDeliveries(
    db,
    dismissed.map((item) => item.id),
    input.nowMs,
  );
  await touchThreadDetail(db, ownerThreadIds(dismissed));
}

export async function takeInboxItem(
  db: JuniorDatabase,
  input: { id: string; nowMs: number; userId: string },
): Promise<boolean> {
  return await db.transaction(async (tx) => {
    const updated = await tx
      .update(juniorInboxItems)
      .set({ assignedToEveryone: false, updatedAt: new Date(input.nowMs) })
      .where(
        and(
          eq(juniorInboxItems.id, input.id),
          eq(juniorInboxItems.status, "open"),
        ),
      )
      .returning(ownerColumns());
    if (!updated[0]) return false;
    await tx
      .delete(juniorInboxItemAssignees)
      .where(eq(juniorInboxItemAssignees.itemId, input.id));
    await tx
      .insert(juniorInboxItemAssignees)
      .values({ itemId: input.id, userId: input.userId });
    await claimInboxItemPush(tx, {
      itemId: input.id,
      nowMs: input.nowMs,
      skipReason: "taken",
      userId: input.userId,
    });
    await touchThreadDetail(tx, ownerThreadIds(updated));
    return true;
  });
}

function subjectNameMatches(query: string): SQL[] {
  const typed = parseTypedQuery(query);
  if (!typed) return [];
  const changes = juniorCodeChanges;
  const todos = juniorTodos;
  const automations = juniorAutomations;
  const items = juniorInboxItems;
  return [
    sql`(split_part(${items.subjectKind}, ':', 1), ${items.subjectId}) in ${subqueries
      .select({ provider: changes.provider, providerId: changes.providerId })
      .from(changes)
      .where(prefixMatch(codeChangeSearchDocument(changes), typed))}`,
    and(
      eq(items.subjectKind, INBOX_SUBJECT_KINDS.todo),
      inArray(
        items.subjectId,
        subqueries
          .select({
            id: sql<string>`${todos.conversationId} || ':' || ${todos.id}`,
          })
          .from(todos)
          .where(prefixMatch(todoSearchDocument(todos), typed)),
      ),
    )!,
    and(
      eq(items.subjectKind, INBOX_SUBJECT_KINDS.automation),
      inArray(
        items.subjectId,
        subqueries
          .select({ id: automations.id })
          .from(automations)
          .where(prefixMatch(automationSearchDocument(automations), typed)),
      ),
    )!,
  ];
}

function searchConditions(
  reader: InboxItemReader,
  filters: Omit<InboxItemFilters, "limit">,
): SQL[] {
  const conditions: SQL[] = [
    inboxItemVisibleTo(reader, filters.statuses),
    inArray(juniorInboxItems.status, [...filters.statuses]),
  ];
  if (filters.after) {
    conditions.push(
      or(
        gt(juniorInboxItems.createdAt, filters.after.createdAt),
        and(
          eq(juniorInboxItems.createdAt, filters.after.createdAt),
          gt(juniorInboxItems.id, filters.after.id),
        ),
      )!,
    );
  }
  if (filters.afterWaiting) {
    if (typeof filters.order !== "object") {
      throw new Error("afterWaiting needs the waiting-first order");
    }
    const needs = inboxItemNeedsUser(filters.order.needsUserId);
    const { createdAt, id, needsUser } = filters.afterWaiting;
    const older = or(
      lt(juniorInboxItems.createdAt, createdAt),
      and(
        eq(juniorInboxItems.createdAt, createdAt),
        lt(juniorInboxItems.id, id),
      ),
    )!;
    conditions.push(
      needsUser ? or(not(needs), and(needs, older))! : and(not(needs), older)!,
    );
  }
  if (filters.closedBefore) {
    conditions.push(
      sql`(${juniorInboxItems.closedAt}, ${juniorInboxItems.id}) < (${filters.closedBefore.closedAt}::timestamptz, ${filters.closedBefore.id})`,
    );
  }
  if (filters.subjectId) {
    conditions.push(eq(juniorInboxItems.subjectId, filters.subjectId));
  }
  if (filters.automationId) {
    conditions.push(inboxItemAddedByAutomation(filters.automationId));
  }
  if (filters.conversationId) {
    conditions.push(inboxItemLinkedTo(filters.conversationId));
  }
  if (filters.assignee) {
    conditions.push(
      "everyone" in filters.assignee
        ? eq(juniorInboxItems.assignedToEveryone, true)
        : inboxItemAssignedTo(filters.assignee.userId, filters.statuses),
    );
  }
  if (filters.ownerKind) {
    conditions.push(eq(juniorInboxItems.ownerKind, filters.ownerKind));
  }
  if (filters.forUserId) {
    conditions.push(inboxItemForUser(filters.forUserId, filters.statuses));
  }
  if (filters.awakeForUserId) {
    conditions.push(not(inboxItemSnoozedBy(filters.awakeForUserId)));
  }
  if (filters.snoozedForUserId) {
    conditions.push(inboxItemSnoozedBy(filters.snoozedForUserId));
  }
  if (filters.query) {
    const pattern = `%${filters.query.replace(/[\\%_]/g, "\\$&")}%`;
    conditions.push(
      or(
        ilike(inboxItemTitle, pattern),
        ilike(inboxItemBody, pattern),
        ...subjectNameMatches(filters.query),
      )!,
    );
  }
  return conditions;
}

export async function searchInboxItems(
  db: JuniorDatabase,
  reader: InboxItemReader,
  filters: InboxItemFilters,
): Promise<InboxItem[]> {
  const rows = await joinInboxItemOwner(
    db
      .select({
        ...itemRowFields(),
        ownerRootConversationId: inboxItemOwner.rootConversationId,
      })
      .from(juniorInboxItems)
      .leftJoin(juniorAutomationRuns, ownerRun())
      .leftJoin(juniorQuestions, itemQuestion)
      .$dynamic(),
  )
    .where(and(...searchConditions(reader, filters)))
    .orderBy(
      ...(filters.order === "closed"
        ? [desc(juniorInboxItems.closedAt), desc(juniorInboxItems.id)]
        : [
            desc(eq(juniorInboxItems.status, "open")),
            ...(typeof filters.order === "object"
              ? [
                  desc(inboxItemNeedsUser(filters.order.needsUserId)),
                  desc(juniorInboxItems.createdAt),
                  desc(juniorInboxItems.id),
                ]
              : filters.order === "oldest"
                ? [asc(juniorInboxItems.createdAt), asc(juniorInboxItems.id)]
                : [
                    desc(juniorInboxItems.updatedAt),
                    desc(juniorInboxItems.id),
                  ]),
          ]),
    )
    .limit(filters.limit);
  const roots = new Map(
    rows.map((row) => [row.item.id, row.ownerRootConversationId]),
  );
  return (await hydrate(db, rows)).map((item) => ({
    ...item,
    ownerRootConversationId: roots.get(item.id) ?? null,
  }));
}
