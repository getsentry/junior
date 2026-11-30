import { and, eq, inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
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
// `subjectOwnerId`, and nothing changes it later. Reads use the stored
// owner and reach its visibility and tenant through it, so they stay live.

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

// A Conversation's Destination is its root's, as for Conversation access.
// An Automation's Destination is its Slack channel.
function ownerDestination(column: SQL): SQL {
  return sql`(case when ${isAutomationAlert}
    then (select ${column} from ${juniorAutomations} join ${juniorDestinations} on ${juniorDestinations.provider} = 'slack' and ${juniorDestinations.providerTenantId} = ${juniorAutomations.teamId} and ${juniorDestinations.providerDestinationId} = ${juniorAutomations.channelId} where ${juniorAutomations.id} = ${item.ownerId})
    else (select ${column} from ${juniorConversations} owner join ${juniorConversations} root on root.conversation_id = owner.root_conversation_id join ${juniorDestinations} on ${juniorDestinations.id} = root.destination_id where owner.conversation_id = ${item.ownerId})
  end)`;
}

// An Automation alert is as visible as its channel. A Conversation's item
// is public only while both its Destination and the Conversation are: a
// Conversation keeps its first visibility when its channel changes, and its
// item must not show more than the Conversation does.
function ownerVisibility(): SQL {
  return sql`(case when ${isAutomationAlert}
    then (select ${juniorDestinations.visibility} from ${juniorAutomations} join ${juniorDestinations} on ${juniorDestinations.provider} = 'slack' and ${juniorDestinations.providerTenantId} = ${juniorAutomations.teamId} and ${juniorDestinations.providerDestinationId} = ${juniorAutomations.channelId} where ${juniorAutomations.id} = ${item.ownerId})
    else (select case when root.visibility = 'public' then ${juniorDestinations.visibility} end from ${juniorConversations} owner join ${juniorConversations} root on root.conversation_id = owner.root_conversation_id join ${juniorDestinations} on ${juniorDestinations.id} = root.destination_id where owner.conversation_id = ${item.ownerId})
  end)`;
}

/**
 * SQL: `public` when the owner is public, else `private`. It is live: when
 * the owner's Destination or Conversation changes, the item follows. A
 * To-do is its assignee's own, so its item is always private.
 */
export function inboxItemVisibility(): SQL<"public" | "private"> {
  return sql<
    "public" | "private"
  >`(case when ${item.subjectKind} <> ${INBOX_SUBJECT_KINDS.todo} and ${ownerVisibility()} = 'public' then 'public' else 'private' end)`;
}

/** SQL: the provider of the owner's tenant, null when it has none. */
export function inboxItemTenantProvider(): SQL<string | null> {
  return sql<
    string | null
  >`${ownerDestination(sql`case when ${juniorDestinations.providerTenantId} <> '' then ${juniorDestinations.provider} end`)}`;
}

/** SQL: the owner's provider tenant id, null when it has none. */
export function inboxItemTenantId(): SQL<string | null> {
  return sql<
    string | null
  >`${ownerDestination(sql`nullif(${juniorDestinations.providerTenantId}, '')`)}`;
}

/** An insert whose subject names another owner than the one given. */
export class InboxItemOwnerMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InboxItemOwnerMismatchError";
  }
}
