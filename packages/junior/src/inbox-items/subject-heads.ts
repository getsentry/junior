import type {
  PluginInboxSubjectAsk,
  PluginRegistration,
} from "@sentry/junior-plugin-api";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import {
  alias,
  type AnyPgColumn,
  PgDialect,
  pgTable,
  text,
} from "drizzle-orm/pg-core";
import type { JuniorDatabase, JuniorSqlMigrationExecutor } from "@/db/db";
import {
  juniorAutomations,
  juniorThreadAnnotations,
  juniorCodeChanges,
  juniorCodeRepositories,
  juniorThreads,
  juniorInboxItemHeads,
  juniorInboxItems,
  juniorTodos,
} from "@/db/schema";
import { subqueries } from "@/db/subqueries";
import { subjectAutomation, subjectTodo } from "@/inbox-items/subject-joins";
import { pluginSubjectKind } from "@/db/subject";
import { INBOX_SUBJECT_KINDS } from "@/inbox-items/subjects";

const VIEW = "junior_inbox_item_heads";

export interface InboxItemHead {
  ask?: string;
  subjectName?: string;
}

const items = juniorInboxItems;
const changes = juniorCodeChanges;
const repositories = juniorCodeRepositories;

type KindHead = { ask?: SQL; kind: string; name: SQL };

function scalar(query: { getSQL(): SQL }): SQL {
  return sql`(${query})`;
}

function titled(title: SQL | AnyPgColumn, fallback: SQL | string): SQL {
  return sql`coalesce(nullif(btrim(${title}), ''), ${fallback})`;
}

function ownerAnnotationTitle(): SQL {
  const annotations = juniorThreadAnnotations;
  return scalar(
    subqueries
      .select({ title: annotations.title })
      .from(annotations)
      .where(
        and(
          eq(annotations.subjectKind, items.subjectKind),
          eq(annotations.subjectId, items.subjectId),
          eq(annotations.kind, "object"),
        ),
      )
      .orderBy(annotations.createdAt, annotations.threadId)
      .limit(1),
  );
}

function codeChangeName(plugin: string): SQL {
  return scalar(
    subqueries
      .select({
        name: sql`${repositories.name} || '#' || ${changes.number} || coalesce(' ' || nullif(${changes.title}, ''), '')`,
      })
      .from(changes)
      .leftJoin(repositories, eq(repositories.id, changes.repositoryId))
      .where(
        and(
          eq(changes.provider, plugin),
          eq(changes.providerId, items.subjectId),
        ),
      ),
  );
}

function askExpression(
  ask: PluginInboxSubjectAsk | undefined,
  stored: SQL | undefined,
): SQL | undefined {
  if (!ask) return undefined;
  if ("label" in ask) return sql`${ask.label}::text`;
  const fallback =
    ask.defaultLabel === undefined ? sql`null` : sql`${ask.defaultLabel}`;
  const cases = Object.entries(ask.labels).map(
    ([value, label]) => sql`when ${value} then ${label}`,
  );
  return cases.length === 0 || !stored
    ? sql`${fallback}::text`
    : sql`(case ${stored} ${sql.join(cases, sql` `)} else ${fallback} end)::text`;
}

function pluginKindHead(
  plugin: string,
  kind: NonNullable<PluginRegistration["inboxSubjects"]>[number],
): KindHead {
  const stored =
    kind.ask && !("label" in kind.ask)
      ? alias(
          pgTable(kind.ask.table, {
            subjectId: text(kind.ask.subjectId),
            value: text(kind.ask.column),
          }),
          "a",
        )
      : undefined;
  const storedAsk =
    stored &&
    scalar(
      subqueries
        .select({ value: sql`${stored.value}::text` })
        .from(stored)
        .where(eq(stored.subjectId, items.subjectId)),
    );
  const name = kind.codeChange
    ? codeChangeName(plugin)
    : kind.owner === "annotation"
      ? titled(ownerAnnotationTitle(), kind.label)
      : sql`${kind.label}::text`;
  const ask = askExpression(kind.ask, storedAsk);
  return {
    kind: pluginSubjectKind(plugin, kind.kind),
    name,
    ...(ask ? { ask } : undefined),
  };
}

function coreKindHeads(): KindHead[] {
  const todoTitle = scalar(
    subqueries
      .select({ title: juniorTodos.title })
      .from(juniorTodos)
      .where(subjectTodo(items, juniorTodos)),
  );
  const automation = (column: AnyPgColumn) =>
    scalar(
      subqueries
        .select({ value: column })
        .from(juniorAutomations)
        .where(subjectAutomation(items, juniorAutomations)),
    );
  const replyTitle = scalar(
    subqueries
      .select({ title: juniorThreads.title })
      .from(juniorThreads)
      .where(eq(juniorThreads.threadId, items.subjectId)),
  );
  return [
    { kind: INBOX_SUBJECT_KINDS.todo, name: titled(todoTitle, "To-do") },
    {
      kind: INBOX_SUBJECT_KINDS.automation,
      name: titled(
        automation(juniorAutomations.title),
        sql`case ${automation(juniorAutomations.kind)} when 'event' then 'Event automation' else 'Scheduled automation' end`,
      ),
    },
    { kind: INBOX_SUBJECT_KINDS.reply, name: titled(replyTitle, "Reply") },
  ];
}

function byKind(
  heads: readonly KindHead[],
  fact: (head: KindHead) => SQL | undefined,
): SQL {
  const cases = heads.flatMap((head) => {
    const value = fact(head);
    return value ? [sql`when ${head.kind} then ${value}`] : [];
  });
  return cases.length === 0
    ? sql`null::text`
    : sql`(case ${items.subjectKind} ${sql.join(cases, sql` `)} end)::text`;
}

function headsQuery(heads: readonly KindHead[]) {
  return subqueries
    .select({
      itemId: items.id,
      ask: sql`case when ${items.status} = 'open' then ${byKind(heads, (head) => head.ask)} end`.as(
        "ask",
      ),
      name: byKind(heads, (head) => head.name).as("name"),
    })
    .from(items)
    .where(
      heads.length === 0
        ? sql`false`
        : inArray(
            items.subjectKind,
            heads.map((head) => head.kind),
          ),
    );
}

function replaceView(query: SQL): string {
  return new PgDialect().sqlToQuery(
    sql`create or replace view ${sql.identifier(VIEW)} (item_id, ask, name) as ${query}`.inlineParams(),
  ).sql;
}

export async function emptyInboxItemHeads(
  executor: Pick<JuniorSqlMigrationExecutor, "execute" | "query">,
): Promise<void> {
  const [view] = await executor.query<{ exists: boolean }>(
    `SELECT to_regclass('${VIEW}') IS NOT NULL AS exists`,
  );
  if (!view?.exists) return;
  await executor.execute(replaceView(headsQuery([]).getSQL()));
}

export async function buildInboxItemHeads(
  executor: Pick<JuniorSqlMigrationExecutor, "execute">,
  plugins: readonly PluginRegistration[],
): Promise<void> {
  const heads = [
    ...coreKindHeads(),
    ...plugins.flatMap((plugin) =>
      (plugin.inboxSubjects ?? []).map((kind) =>
        pluginKindHead(plugin.manifest.name, kind),
      ),
    ),
  ];
  await executor.execute(replaceView(headsQuery(heads).getSQL()));
}

export const inboxItemHeadColumns = {
  ask: juniorInboxItemHeads.ask,
  name: juniorInboxItemHeads.name,
};

export function inboxItemHead(row: {
  ask: string | null;
  name: string | null;
}): InboxItemHead {
  const head: InboxItemHead = {};
  if (row.ask) head.ask = row.ask;
  if (row.name) head.subjectName = row.name;
  return head;
}

export async function readInboxItemHeads(
  db: Pick<JuniorDatabase, "select">,
  itemIds: readonly string[],
): Promise<Map<string, InboxItemHead>> {
  if (itemIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(juniorInboxItemHeads)
    .where(inArray(juniorInboxItemHeads.itemId, [...itemIds]));
  return new Map(
    rows.map(({ itemId, ...row }) => [itemId, inboxItemHead(row)]),
  );
}

export function inboxItemHeadline(
  item: InboxItemHead & { title: string },
): string {
  const name = item.subjectName ?? item.title;
  if (!item.ask) return name;
  return name ? `${item.ask} · ${name}` : item.ask;
}

const MAX_TITLE_CHARS = 200;

export function cutInboxItemTitle(text: string): string {
  return text.length <= MAX_TITLE_CHARS
    ? text
    : `${text.slice(0, MAX_TITLE_CHARS - 1)}…`;
}
