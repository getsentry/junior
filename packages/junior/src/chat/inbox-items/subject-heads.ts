/**
 * What an Inbox item's headline shows, read from where each fact lives: a
 * plugin kind's `ask`, its code change or owner Annotation, and the To-do,
 * Automation, or Conversation of a core kind. `junior upgrade` compiles
 * them into `junior_inbox_item_heads`, so a read needs no plugin list and
 * the item stores no copy.
 */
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
  juniorConversationAnnotations,
  juniorCodeChanges,
  juniorCodeRepositories,
  juniorConversations,
  juniorInboxItemHeads,
  juniorInboxItems,
  juniorTodos,
} from "@/db/schema";
import { subqueries } from "@/db/subqueries";
import { subjectAutomation, subjectTodo } from "./subject-joins";
import { INBOX_SUBJECT_KINDS, pluginSubjectKind } from "./subjects";

const VIEW = "junior_inbox_item_heads";

/** The facts of one item that its headline shows. */
export interface InboxItemHead {
  ask?: string;
  subjectName?: string;
}

const items = juniorInboxItems;
const changes = juniorCodeChanges;
const repositories = juniorCodeRepositories;

// What one kind's headline shows, as SQL on its item's row. A kind with no
// `ask` asks nothing.
type KindHead = { ask?: SQL; kind: string; name: SQL };

// A scalar subquery: one fact that a lookup reads for the item's row.
function scalar(query: { getSQL(): SQL }): SQL {
  return sql`(${query})`;
}

// A subject's title, or the fallback when it has none.
function titled(title: SQL | AnyPgColumn, fallback: SQL | string): SQL {
  return sql`coalesce(nullif(btrim(${title}), ''), ${fallback})`;
}

// The title of the Annotation that owns the item, as in `owner.ts`.
function ownerAnnotationTitle(): SQL {
  const annotations = juniorConversationAnnotations;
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
      .orderBy(annotations.createdAt, annotations.conversationId)
      .limit(1),
  );
}

// A code change is named like `getsentry/junior#57 Fix the thing`.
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

// The headline of one plugin kind.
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
  // An Annotation's subject is named by its title, and any other subject
  // by its kind.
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

// Core kinds named by their To-do, Automation, or Conversation. They sit
// here because the view is one statement; a subject with no title shows
// its kind. A question keeps its own text in `junior_questions`.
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
      .select({ title: juniorConversations.title })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, items.subjectId)),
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

// `case subject_kind when <kind> then <fact> ... end` over the kinds that
// have the fact.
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

// One row for each item of a kind that has a headline. Each fact is a lookup
// from the item's own row, so the view reads one table and a query that
// joins it by item id reads only the items it joins. Postgres cannot push
// that join into a union of joined branches, so it builds every item's head.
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

// A view's query cannot take bind parameters, so its values are inlined.
function replaceView(query: SQL): string {
  return new PgDialect().sqlToQuery(
    sql`create or replace view ${sql.identifier(VIEW)} (item_id, ask, name) as ${query}`.inlineParams(),
  ).sql;
}

/**
 * Replace the view with one that reads nothing, so plugin and core
 * migrations can change the columns that it reads. A new database has no
 * view yet, and its core migration creates it.
 */
export async function emptyInboxItemHeads(
  executor: Pick<JuniorSqlMigrationExecutor, "execute" | "query">,
): Promise<void> {
  const [view] = await executor.query<{ exists: boolean }>(
    `SELECT to_regclass('${VIEW}') IS NOT NULL AS exists`,
  );
  if (!view?.exists) return;
  await executor.execute(replaceView(headsQuery([]).getSQL()));
}

/**
 * Rebuild the view: the core kinds, and each plugin kind.
 */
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

/** The columns of `junior_inbox_item_heads` that a headline reads. */
export const inboxItemHeadColumns = {
  ask: juniorInboxItemHeads.ask,
  name: juniorInboxItemHeads.name,
};

/** The headline facts of one row of `junior_inbox_item_heads`. */
export function inboxItemHead(row: {
  ask: string | null;
  name: string | null;
}): InboxItemHead {
  const head: InboxItemHead = {};
  if (row.ask) head.ask = row.ask;
  if (row.name) head.subjectName = row.name;
  return head;
}

/**
 * Read the headline facts of the items of a page, by item id. One
 * statement covers the page.
 */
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

/**
 * The one line that names an item on every surface: its ask, then its
 * subject's name, such as `Ready to merge · getsentry/junior#57 Fix the
 * thing`. An item without them shows its own title.
 */
export function inboxItemHeadline(
  item: InboxItemHead & { title: string },
): string {
  const name = item.subjectName ?? item.title;
  if (!item.ask) return name;
  return name ? `${item.ask} · ${name}` : item.ask;
}
