import {
  and,
  eq,
  inArray,
  ne,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { alias, type PgSelect } from "drizzle-orm/pg-core";
import type { ProviderTenant } from "@/api/conversations/access";
import type { AppContext } from "@/app/context-types";
import {
  INBOX_SUBJECT_KINDS,
  pluginSubjectKind,
} from "@/chat/inbox-items/subjects";
import {
  juniorAutomations,
  juniorConversationAnnotations,
  juniorConversations,
  juniorDestinations,
  juniorInboxItems,
  juniorQuestions,
} from "@/db/schema";

// An item stores its owner, the Conversation or Automation that its subject
// names. `insertInboxItem` writes it once and checks it against
// `subjectOwnerId`, and nothing changes it later. Reads join the stored
// owner and its Destination (`joinInboxItemOwner`) and read its visibility
// and tenant there, so they stay live.

const item = juniorInboxItems;

const annotations = juniorConversationAnnotations;

// The Conversation that first saved an object Annotation of the subject's
// object, such as the one that created a GitHub issue. An attached link
// does not make its Conversation the owner.
// `junior_conversation_annotations_subject_idx` serves this lookup.
function annotationOwner(kind: string): SQL {
  return sql`(select ${annotations.conversationId} from ${annotations} where ${annotations.subjectKind} = ${kind} and ${annotations.subjectId} = ${item.subjectId} and ${annotations.kind} = 'object' order by ${annotations.createdAt}, ${annotations.conversationId} limit 1)`;
}

/** SQL: the owner Conversation of a plugin item, from the plugin's table. */
function pluginOwnerCases(app: Pick<AppContext, "plugins">): SQL[] {
  return app.plugins.flatMap((plugin) =>
    (plugin.inboxSubjects ?? []).map((subject) => {
      const kind = pluginSubjectKind(plugin.manifest.name, subject.kind);
      if (subject.owner === "annotation") {
        return sql`when ${kind} then ${annotationOwner(kind)}`;
      }
      const { conversationId, subjectId, table } = subject.owner;
      const owner = sql`${sql.identifier(table)}.${sql.identifier(conversationId)}`;
      return sql`when ${kind} then (select ${owner} from ${sql.identifier(table)} where ${sql.identifier(table)}.${sql.identifier(subjectId)} = ${item.subjectId} and ${owner} is not null)`;
    }),
  );
}

// The id of the Conversation that owns a To-do's item.
function todoItemOwnerConversationId(): SQL<string> {
  return sql<string>`regexp_replace(${item.subjectId}, ':[^:]*$', '')`;
}

// The owner that the subject names: the asking Conversation of a question,
// the Automation of an alert, or the Conversation that a plugin's owner
// table or Annotations name. Null for a subject whose owner row is gone.
function subjectOwnerConversationId(
  app: Pick<AppContext, "plugins">,
): SQL<string | null> {
  return sql<string | null>`(case ${item.subjectKind}
    when ${INBOX_SUBJECT_KINDS.question} then (select ${juniorQuestions.conversationId} from ${juniorQuestions} where ${juniorQuestions.id} = ${item.subjectId})
    when ${INBOX_SUBJECT_KINDS.reply} then ${item.subjectId}
    when ${INBOX_SUBJECT_KINDS.todo} then ${todoItemOwnerConversationId()}
    ${sql.join(pluginOwnerCases(app), sql` `)}
  end)`;
}

const isAutomationAlert = sql`${item.ownerKind} = 'automation'`;

/**
 * SQL: the id of the owner that the item's subject names. Only an insert
 * reads it, to check the owner that it stores.
 */
export function subjectOwnerId(
  app: Pick<AppContext, "plugins">,
): SQL<string | null> {
  return sql<
    string | null
  >`(case when ${item.subjectKind} = ${INBOX_SUBJECT_KINDS.automation} then ${item.subjectId} else ${subjectOwnerConversationId(app)} end)`;
}

/** SQL: the id of the item's owner Conversation, null for an Automation. */
export function inboxItemOwnerConversationId(): SQL<string | null> {
  return sql<
    string | null
  >`(case when ${item.ownerKind} = 'conversation' then ${item.ownerId} end)`;
}

/** SQL: the Conversation owns the item. */
export function inboxItemOwnedByConversation(
  conversationId: SQL | AnyColumn | string,
): SQL {
  return and(
    eq(item.ownerKind, "conversation"),
    eq(item.ownerId, conversationId),
  )!;
}

/** SQL: one of these Conversations owns the item. */
export function inboxItemOwnedByConversations(
  conversationIds: readonly string[],
): SQL {
  return and(
    eq(item.ownerKind, "conversation"),
    inArray(item.ownerId, [...conversationIds]),
  )!;
}

/** The owner Conversation of the item, joined by `joinInboxItemOwner`. */
export const inboxItemOwner = alias(juniorConversations, "inbox_item_owner");
const ownerDestination = alias(
  juniorDestinations,
  "inbox_item_owner_destination",
);
const ownerAutomation = alias(juniorAutomations, "inbox_item_owner_automation");
const automationDestination = alias(
  juniorDestinations,
  "inbox_item_automation_destination",
);

/**
 * Join the owner of each item of `query` and the owner's Destination: a
 * Conversation's own Destination, which is its root's, or an Automation's
 * Slack channel. The access rules of the item read these joins, so every
 * query that checks them joins its owner here.
 */
export function joinInboxItemOwner<T extends PgSelect>(query: T) {
  return query
    .leftJoin(
      inboxItemOwner,
      inboxItemOwnedByConversation(inboxItemOwner.conversationId),
    )
    .leftJoin(
      ownerDestination,
      eq(ownerDestination.id, inboxItemOwner.destinationId),
    )
    .leftJoin(
      ownerAutomation,
      and(isAutomationAlert, eq(ownerAutomation.id, item.ownerId)),
    )
    .leftJoin(
      automationDestination,
      and(
        eq(automationDestination.provider, "slack"),
        eq(automationDestination.providerTenantId, ownerAutomation.teamId),
        eq(
          automationDestination.providerDestinationId,
          ownerAutomation.channelId,
        ),
      ),
    );
}

/**
 * SQL: the item is public. An Automation alert is as visible as its
 * channel. A Conversation's item is public only while the Conversation and
 * its Destination both are, so it never shows more than the Conversation. A
 * To-do is its assignee's own, so it is always private. Reads the joins of
 * `joinInboxItemOwner`.
 */
export function inboxItemIsPublic(): SQL {
  return and(
    ne(item.subjectKind, INBOX_SUBJECT_KINDS.todo),
    or(
      and(
        eq(inboxItemOwner.visibility, "public"),
        eq(ownerDestination.visibility, "public"),
      ),
      eq(automationDestination.visibility, "public"),
    ),
  )!;
}

/** SQL: the item is not public (`inboxItemIsPublic`). */
export function inboxItemIsPrivate(): SQL {
  return sql`(${inboxItemIsPublic()}) is not true`;
}

/**
 * SQL: the item is public in one of these provider tenants. Reads the joins
 * of `joinInboxItemOwner`.
 */
export function inboxItemPublicIn(tenants: readonly ProviderTenant[]): SQL {
  const inTenants = (destination: {
    provider: AnyColumn;
    providerTenantId: AnyColumn;
  }): SQL =>
    or(
      ...tenants.map((tenant) =>
        and(
          eq(destination.provider, tenant.provider),
          eq(destination.providerTenantId, tenant.providerTenantId),
        ),
      ),
    ) ?? sql`false`;
  return and(
    inboxItemIsPublic(),
    or(inTenants(ownerDestination), inTenants(automationDestination)),
  )!;
}

/** SQL: `public` when the item is public, else `private`. */
export function inboxItemVisibility(): SQL<"public" | "private"> {
  return sql<
    "public" | "private"
  >`(case when ${inboxItemIsPublic()} then 'public' else 'private' end)`;
}

const ownerTenantId = sql`coalesce(${ownerDestination.providerTenantId}, ${automationDestination.providerTenantId})`;

/** SQL: the provider of the owner's tenant, null when it has none. */
export function inboxItemTenantProvider(): SQL<string | null> {
  return sql<
    string | null
  >`(case when ${ownerTenantId} <> '' then coalesce(${ownerDestination.provider}, ${automationDestination.provider}) end)`;
}

/** SQL: the owner's provider tenant id, null when it has none. */
export function inboxItemTenantId(): SQL<string | null> {
  return sql<string | null>`nullif(${ownerTenantId}, '')`;
}

/** An insert whose subject names another owner than the one given. */
export class InboxItemOwnerMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InboxItemOwnerMismatchError";
  }
}
