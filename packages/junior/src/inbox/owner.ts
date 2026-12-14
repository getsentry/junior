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
import type { ProviderTenant } from "@/threads/access";
import type { AppContext } from "@/app/context-types";
import { INBOX_SUBJECT_KINDS, pluginSubjectKind } from "@/inbox/subjects";
import {
  juniorAutomations,
  juniorThreadAnnotations,
  juniorThreads,
  juniorDestinations,
  juniorInboxItems,
  juniorQuestions,
} from "@/db/schema";

const item = juniorInboxItems;

const annotations = juniorThreadAnnotations;

function annotationOwner(kind: string): SQL {
  return sql`(select ${annotations.conversationId} from ${annotations} where ${annotations.subjectKind} = ${kind} and ${annotations.subjectId} = ${item.subjectId} and ${annotations.kind} = 'object' order by ${annotations.createdAt}, ${annotations.conversationId} limit 1)`;
}

function pluginOwnerCases(app: Pick<AppContext, "plugins">): SQL[] {
  return app.plugins.flatMap((plugin) =>
    (plugin.inboxSubjects ?? []).map((subject) => {
      const kind = pluginSubjectKind(plugin.manifest.name, subject.kind);
      if (subject.owner === "annotation") {
        return sql`when ${kind} then ${annotationOwner(kind)}`;
      }
      const { threadId: conversationId, subjectId, table } = subject.owner;
      const owner = sql`${sql.identifier(table)}.${sql.identifier(conversationId)}`;
      return sql`when ${kind} then (select ${owner} from ${sql.identifier(table)} where ${sql.identifier(table)}.${sql.identifier(subjectId)} = ${item.subjectId} and ${owner} is not null)`;
    }),
  );
}

function todoItemOwnerThreadId(): SQL<string> {
  return sql<string>`regexp_replace(${item.subjectId}, ':[^:]*$', '')`;
}

function subjectOwnerThreadId(
  app: Pick<AppContext, "plugins">,
): SQL<string | null> {
  return sql<string | null>`(case ${item.subjectKind}
    when ${INBOX_SUBJECT_KINDS.question} then (select ${juniorQuestions.conversationId} from ${juniorQuestions} where ${juniorQuestions.id} = ${item.subjectId})
    when ${INBOX_SUBJECT_KINDS.reply} then ${item.subjectId}
    when ${INBOX_SUBJECT_KINDS.todo} then ${todoItemOwnerThreadId()}
    ${sql.join(pluginOwnerCases(app), sql` `)}
  end)`;
}

const isAutomationAlert = sql`${item.ownerKind} = 'automation'`;

export function subjectOwnerId(
  app: Pick<AppContext, "plugins">,
): SQL<string | null> {
  return sql<
    string | null
  >`(case when ${item.subjectKind} = ${INBOX_SUBJECT_KINDS.automation} then ${item.subjectId} else ${subjectOwnerThreadId(app)} end)`;
}

export function inboxItemOwnerThreadId(): SQL<string | null> {
  return sql<
    string | null
  >`(case when ${item.ownerKind} = 'conversation' then ${item.ownerId} end)`;
}

export function inboxItemOwnedByThread(
  conversationId: SQL | AnyColumn | string,
): SQL {
  return and(
    eq(item.ownerKind, "conversation"),
    eq(item.ownerId, conversationId),
  )!;
}

export function inboxItemOwnedByThreads(
  conversationIds: readonly string[],
): SQL {
  return and(
    eq(item.ownerKind, "conversation"),
    inArray(item.ownerId, [...conversationIds]),
  )!;
}

export const inboxItemOwner = alias(juniorThreads, "inbox_item_owner");
const ownerAutomation = alias(juniorAutomations, "inbox_item_owner_automation");
const ownerDestination = alias(
  juniorDestinations,
  "inbox_item_owner_destination",
);

export function joinInboxItemOwner<T extends PgSelect>(query: T) {
  return query
    .leftJoin(
      inboxItemOwner,
      inboxItemOwnedByThread(inboxItemOwner.conversationId),
    )
    .leftJoin(
      ownerAutomation,
      and(isAutomationAlert, eq(ownerAutomation.id, item.ownerId)),
    )
    .leftJoin(
      ownerDestination,
      eq(
        ownerDestination.id,
        sql`coalesce(${inboxItemOwner.destinationId}, ${ownerAutomation.destinationId})`,
      ),
    );
}

export function inboxItemIsPublic(): SQL {
  return and(
    ne(item.subjectKind, INBOX_SUBJECT_KINDS.todo),
    eq(ownerDestination.visibility, "public"),
    or(isAutomationAlert, eq(inboxItemOwner.visibility, "public")),
  )!;
}

export function inboxItemIsPrivate(): SQL {
  return sql`(${inboxItemIsPublic()}) is not true`;
}

export function inboxItemPublicIn(tenants: readonly ProviderTenant[]): SQL {
  const inTenants =
    or(
      ...tenants.map((tenant) =>
        and(
          eq(ownerDestination.provider, tenant.provider),
          eq(ownerDestination.providerTenantId, tenant.providerTenantId),
        ),
      ),
    ) ?? sql`false`;
  return and(inboxItemIsPublic(), inTenants)!;
}

export function inboxItemVisibility(): SQL<"public" | "private"> {
  return sql<
    "public" | "private"
  >`(case when ${inboxItemIsPublic()} then 'public' else 'private' end)`;
}

export function inboxItemTenantProvider(): SQL<string | null> {
  return sql<
    string | null
  >`(case when ${ownerDestination.providerTenantId} <> '' then ${ownerDestination.provider} end)`;
}

export function inboxItemTenantId(): SQL<string | null> {
  return sql<string | null>`nullif(${ownerDestination.providerTenantId}, '')`;
}

export class InboxItemOwnerMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InboxItemOwnerMismatchError";
  }
}
