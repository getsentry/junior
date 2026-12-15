import type { AppContext } from "@/app/context-types";
import type { User } from "@sentry/junior-plugin-api";
import {
  inboxItemIsPrivate,
  inboxItemIsPublic,
  inboxItemOwnedByThread,
  inboxItemOwner,
  inboxItemPublicIn,
} from "@/inbox/owner";
import { and, eq, exists, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { readThreadAccessFromSql, type ProviderTenant } from "@/threads/access";
import { threadVisibleTo } from "@/threads/membership";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import {
  juniorAutomationRuns,
  juniorThreads,
  juniorInboxItemAssignees,
  juniorInboxItemThreads,
  juniorInboxItems,
} from "@/db/schema";
import type { InboxItem, InboxItemStatus, InboxItemVisibility } from "./store";
import {
  INBOX_SUBJECT_KINDS,
  subjectKindPlugin,
  subjectTodo,
  type InboxItemSubject,
} from "./subjects";
import { subqueries } from "@/db/subqueries";

export interface InboxItemReader {
  automationId?: string;
  conversationId?: string;
  publicConversationId?: string;
  tenants?: readonly ProviderTenant[];
  userId?: string;
  ownerAudienceUserId?: string;
}

function isSameTenant(
  a: ProviderTenant | undefined,
  b: ProviderTenant | undefined,
): boolean {
  return (
    a?.provider === b?.provider && a?.providerTenantId === b?.providerTenantId
  );
}

export function inboxItemReaderForUser(user: User): InboxItemReader {
  return {
    tenants: user.identities.flatMap((identity) =>
      identity.providerTenantId
        ? [
            {
              provider: identity.provider,
              providerTenantId: identity.providerTenantId,
            },
          ]
        : [],
    ),
    userId: user.id,
    ownerAudienceUserId: user.id,
  };
}

const assignedItem = alias(juniorInboxItems, "assigned_item");
const assignedRow = alias(juniorInboxItems, "assigned_row");
const assignedOwner = alias(juniorThreads, "assigned_owner");

export function inboxItemAssignedTo(
  userId: string,
  statuses: readonly InboxItemStatus[],
): SQL {
  const db = subqueries;
  const candidates = db
    .select({ id: assignedItem.id })
    .from(assignedItem)
    .where(
      and(
        inArray(assignedItem.status, [...statuses]),
        exists(
          db
            .select({ one: sql`1` })
            .from(juniorInboxItemAssignees)
            .where(
              and(
                eq(juniorInboxItemAssignees.itemId, assignedItem.id),
                eq(juniorInboxItemAssignees.userId, userId),
              ),
            ),
        ),
      ),
    );
  const assigned = db
    .select({ id: assignedRow.id })
    .from(assignedRow)
    .leftJoin(
      assignedOwner,
      and(
        eq(assignedRow.ownerKind, "conversation"),
        eq(assignedOwner.conversationId, assignedRow.ownerId),
      ),
    )
    .where(
      and(
        inArray(assignedRow.id, candidates),
        or(
          ne(assignedRow.subjectKind, INBOX_SUBJECT_KINDS.todo),
          threadVisibleTo(assignedOwner, userId),
        ),
      ),
    );
  return sql`${juniorInboxItems.id} = any(array(${assigned}))`;
}

export function inboxItemNeedsUser(userId: string): SQL {
  return and(
    eq(juniorInboxItems.status, "open"),
    eq(juniorInboxItems.kind, "action"),
    inboxItemAssignedTo(userId, ["open"]),
  )!;
}

export function inboxItemNeedsInput(): SQL {
  return and(
    eq(juniorInboxItems.status, "open"),
    eq(juniorInboxItems.kind, "action"),
  )!;
}

export function inboxItemForUser(
  userId: string,
  statuses: readonly InboxItemStatus[],
): SQL {
  return or(
    eq(juniorInboxItems.assignedToEveryone, true),
    sql`not exists (select 1 from ${juniorInboxItemAssignees} where ${juniorInboxItemAssignees.itemId} = ${juniorInboxItems.id})`,
    inboxItemAssignedTo(userId, statuses),
  )!;
}

function inboxItemForEveryoneOfOwner(userId: string): SQL {
  return and(
    inboxItemIsPrivate(),
    ne(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.todo),
    or(
      eq(juniorInboxItems.assignedToEveryone, true),
      sql`not exists (select 1 from ${juniorInboxItemAssignees} where ${juniorInboxItemAssignees.itemId} = ${juniorInboxItems.id})`,
    ),
    eq(juniorInboxItems.ownerKind, "conversation"),
    threadVisibleTo(inboxItemOwner, userId),
  )!;
}

export function inboxItemLinkedTo(threadId: string): SQL {
  return sql`exists (select 1 from ${juniorInboxItemThreads} where ${juniorInboxItemThreads.itemId} = ${juniorInboxItems.id} and ${juniorInboxItemThreads.conversationId} = ${threadId})`;
}

export function inboxItemAddedByAutomation(automationId: string): SQL {
  return sql`exists (select 1 from ${juniorAutomationRuns} where ${inboxItemOwnedByThread(juniorAutomationRuns.conversationId)} and ${juniorAutomationRuns.automationId} = ${automationId})`;
}

export function inboxItemAddedByAnyAutomation(): SQL {
  return sql`exists (select 1 from ${juniorAutomationRuns} where ${inboxItemOwnedByThread(juniorAutomationRuns.conversationId)})`;
}

export function inboxItemVisibleTo(
  reader: InboxItemReader,
  statuses: readonly InboxItemStatus[],
): SQL {
  return (
    or(
      ...(reader.tenants?.length ? [inboxItemPublicIn(reader.tenants)] : []),
      ...(reader.userId ? [inboxItemAssignedTo(reader.userId, statuses)] : []),
      ...(reader.ownerAudienceUserId
        ? [inboxItemForEveryoneOfOwner(reader.ownerAudienceUserId)]
        : []),
      ...(reader.conversationId
        ? [inboxItemLinkedTo(reader.conversationId)]
        : []),
      ...(reader.publicConversationId
        ? [
            and(
              inboxItemIsPublic(),
              eq(juniorInboxItems.kind, "action"),
              inboxItemLinkedTo(reader.publicConversationId),
            )!,
          ]
        : []),
      ...(reader.automationId
        ? [inboxItemAddedByAutomation(reader.automationId)]
        : []),
    ) ?? sql`false`
  );
}

function isPublicQuestion(item: InboxItem): boolean {
  return item.visibility === "public" && item.kind === "action";
}

export function canReadInboxItem(
  item: InboxItem,
  reader: InboxItemReader,
): boolean {
  return (
    (item.visibility === "public" &&
      item.tenant !== undefined &&
      (reader.tenants ?? []).some((tenant) =>
        isSameTenant(tenant, item.tenant),
      )) ||
    (reader.userId !== undefined &&
      item.assignees.some((assignee) => assignee.userId === reader.userId)) ||
    (reader.conversationId !== undefined &&
      item.conversationIds.includes(reader.conversationId)) ||
    (reader.publicConversationId !== undefined &&
      isPublicQuestion(item) &&
      item.conversationIds.includes(reader.publicConversationId)) ||
    (reader.automationId !== undefined &&
      item.addedByAutomationId === reader.automationId)
  );
}

export async function canUserReadInboxItem(
  app: Pick<AppContext, "sql">,
  item: InboxItem,
  user: User,
): Promise<boolean> {
  const todo = subjectTodo(item.subject);
  if (todo) {
    if (!item.assignees.some((assignee) => assignee.userId === user.id)) {
      return false;
    }
    const access = await readThreadAccessFromSql(
      app.sql.db(),
      [todo.conversationId],
      user,
    );
    return access.get(todo.conversationId)?.canViewPrivateContent === true;
  }
  if (canReadInboxItem(item, inboxItemReaderForUser(user))) return true;
  const ownerId =
    item.visibility === "private" &&
    item.owner.kind === "conversation" &&
    isInboxItemForEveryone(item)
      ? item.owner.id
      : undefined;
  const access = await readThreadAccessFromSql(
    app.sql.db(),
    [...item.conversationIds, ...(ownerId ? [ownerId] : [])],
    user,
  );
  if (ownerId && access.get(ownerId)?.canViewPrivateContent) return true;
  return item.conversationIds.some((id) => {
    const thread = access.get(id);
    return (
      thread?.isParticipant === true ||
      (isPublicQuestion(item) && thread?.visibility === "public")
    );
  });
}

export async function inboxItemReaderForUserInThread(
  app: Pick<AppContext, "sql">,
  user: User,
  threadId: string,
): Promise<InboxItemReader> {
  const reader = inboxItemReaderForUser(user);
  const access = await readThreadAccessFromSql(app.sql.db(), [threadId], user);
  const thread = access.get(threadId);
  if (thread?.isParticipant) return { ...reader, conversationId: threadId };
  return thread?.visibility === "public"
    ? { ...reader, publicConversationId: threadId }
    : reader;
}

export interface InboxItemAgentScope {
  actorIsPerson: boolean;
  appUserId?: string;
  inPrivateConversation: boolean;
  reader: InboxItemReader;
  tenant?: ProviderTenant;
  user?: User;
}

export async function readInboxItemAgentScope(
  app: Pick<AppContext, "sql">,
  context: Pick<
    ToolRuntimeContext,
    "actorIsApp" | "conversationId" | "resolveActorIdentity" | "source"
  >,
): Promise<InboxItemAgentScope> {
  const resolved = await context.resolveActorIdentity?.();
  const actor = context.actorIsApp ? undefined : resolved;
  const appUserId = context.actorIsApp ? resolved?.user?.id : undefined;
  const user = actor?.user;
  const automationId =
    context.source.kind === "scheduled_automation" ||
    context.source.kind === "event_automation"
      ? context.source.automationId
      : undefined;
  const current = (
    await readThreadAccessFromSql(app.sql.db(), [context.conversationId], user)
  ).get(context.conversationId);
  const tenant = current?.tenant;
  return {
    actorIsPerson: actor !== undefined,
    ...(appUserId ? { appUserId } : undefined),
    inPrivateConversation: current?.visibility !== "public",
    reader: {
      conversationId: context.conversationId,
      ...(automationId ? { automationId } : undefined),
      ...(tenant ? { tenants: [tenant] } : undefined),
    },
    ...(tenant ? { tenant } : undefined),
    ...(user ? { user } : undefined),
  };
}

export function inboxItemPlugin(
  item: Pick<InboxItem, "subject">,
): string | undefined {
  return subjectKindPlugin(item.subject.kind);
}

export function isAutomationAlertItem(item: Pick<InboxItem, "subject">) {
  return item.subject.kind === INBOX_SUBJECT_KINDS.automation;
}

export function isPluginInboxItem(item: Pick<InboxItem, "subject">) {
  return inboxItemPlugin(item) !== undefined;
}

export function questionSubject(id: string): InboxItemSubject {
  return { id, kind: INBOX_SUBJECT_KINDS.question };
}

export function canAgentChangeInboxItem(
  item: InboxItem,
  scope: InboxItemAgentScope,
): boolean {
  if (item.subject.kind !== INBOX_SUBJECT_KINDS.question) return false;
  if (item.owner.kind !== "conversation") return false;
  if (!isSameTenant(item.tenant, scope.tenant)) return false;
  if (item.visibility === "public") return !scope.inPrivateConversation;
  return (
    item.owner.id === scope.reader.conversationId ||
    (scope.reader.automationId !== undefined &&
      item.addedByAutomationId === scope.reader.automationId)
  );
}

export async function requireInboxItemLinks(
  app: Pick<AppContext, "sql">,
  args: {
    allowedIds: ReadonlySet<string>;
    conversationIds: readonly string[];
    scope: InboxItemAgentScope;
    tenant: ProviderTenant | undefined;
    visibility: InboxItemVisibility;
  },
): Promise<void> {
  const access = await readThreadAccessFromSql(
    app.sql.db(),
    args.conversationIds,
    args.scope.user,
  );
  for (const threadId of args.conversationIds) {
    const thread = access.get(threadId);
    if (!thread || !isSameTenant(thread.tenant, args.tenant)) {
      throw new ToolInputError(
        `Thread ${threadId} is not found. Check thread_ids, or search Threads to find the id.`,
      );
    }
    if (args.allowedIds.has(threadId)) continue;
    if (args.visibility === "private") {
      throw new ToolInputError(
        "A private item links only to the Thread that added it. Remove the other ids from `thread_ids`.",
      );
    }
    if (thread.visibility !== "public") {
      throw new ToolInputError(
        thread.canViewPrivateContent
          ? `Thread ${threadId} is private. Only public Threads can be linked.`
          : `Thread ${threadId} is not found. Check thread_ids, or search Threads to find the id.`,
      );
    }
  }
}

export function isInboxItemForEveryone(item: InboxItem): boolean {
  return item.assignedToEveryone || item.assignees.length === 0;
}

export function canActOnInboxItem(item: InboxItem, userId: string): boolean {
  if (item.status !== "open") return false;
  if (isInboxItemForEveryone(item)) return true;
  return item.assignees.some((assignee) => assignee.userId === userId);
}

export function hasAssigneeRoles(
  app: Pick<AppContext, "plugins">,
  item: Pick<InboxItem, "subject">,
): boolean {
  const pluginName = inboxItemPlugin(item);
  if (!pluginName) return false;
  const own = item.subject.kind.slice(pluginName.length + 1);
  return Boolean(
    app.plugins
      .find((plugin) => plugin.manifest.name === pluginName)
      ?.inboxSubjects?.find((subject) => subject.kind === own)?.assigneeRoles,
  );
}

export function canAnswerInboxItem(
  app: Pick<AppContext, "plugins">,
  item: InboxItem,
  userId: string,
): boolean {
  if (canActOnInboxItem(item, userId)) return true;
  return (
    item.status === "open" &&
    item.owner.kind === "conversation" &&
    item.subject.kind !== INBOX_SUBJECT_KINDS.todo &&
    !hasAssigneeRoles(app, item)
  );
}

export function itemNeedsUser(item: InboxItem, userId: string): boolean {
  return (
    item.status === "open" &&
    item.kind === "action" &&
    item.assignees.some((assignee) => assignee.userId === userId)
  );
}

export function isOnlyAssignee(item: InboxItem, userId: string): boolean {
  return (
    !item.assignedToEveryone &&
    item.assignees.length === 1 &&
    item.assignees[0]?.userId === userId
  );
}
