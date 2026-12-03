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
  unionAll,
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

// The row of one view branch. Each branch selects these in this order.
function headRow(ask: SQL, name: SQL) {
  return {
    itemId: items.id,
    ask: sql<
      string | null
    >`case when ${items.status} = 'open' then ${ask} end`.as("ask"),
    name: name.as("name"),
  };
}

// A subject's title, or the fallback when it has none.
function titled(title: SQL | AnyPgColumn, fallback: SQL | string): SQL {
  return sql`coalesce(nullif(btrim(${title}), ''), ${fallback})`;
}

// The title of the Annotation that owns the item, as in `owner.ts`.
function ownerAnnotation() {
  const annotations = juniorConversationAnnotations;
  return subqueries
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
    .limit(1)
    .as("o");
}

// A branch that reads no rows, for a view with no kind to read.
function emptyBranch() {
  return subqueries
    .select(headRow(sql`null::text`, sql`null::text`))
    .from(items)
    .where(sql`false`);
}

function askExpression(
  ask: PluginInboxSubjectAsk | undefined,
  stored: SQL | undefined,
): SQL {
  if (!ask) return sql`null::text`;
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

// One SELECT for the items of one plugin kind.
function kindBranch(
  plugin: string,
  kind: NonNullable<PluginRegistration["inboxSubjects"]>[number],
) {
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
  const owner =
    kind.owner === "annotation" && !kind.codeChange
      ? ownerAnnotation()
      : undefined;
  // A code change is named like `getsentry/junior#57 Fix the thing`, an
  // Annotation's subject by its title, and any other subject by its kind.
  const name = kind.codeChange
    ? sql`${repositories.name} || '#' || ${changes.number} || coalesce(' ' || nullif(${changes.title}, ''), '')`
    : owner
      ? titled(owner.title, kind.label)
      : sql`${kind.label}::text`;
  let branch = subqueries
    .select(
      headRow(
        askExpression(kind.ask, stored && sql`${stored.value}::text`),
        name,
      ),
    )
    .from(items)
    .$dynamic();
  if (kind.codeChange) {
    branch = branch
      .leftJoin(
        changes,
        and(
          eq(changes.provider, plugin),
          eq(changes.providerId, items.subjectId),
        ),
      )
      .leftJoin(repositories, eq(repositories.id, changes.repositoryId));
  }
  if (owner) {
    branch = branch.leftJoinLateral(owner, sql`true`);
  }
  if (stored) {
    branch = branch.leftJoin(stored, eq(stored.subjectId, items.subjectId));
  }
  return branch.where(
    eq(items.subjectKind, pluginSubjectKind(plugin, kind.kind)),
  );
}

// Core kinds named by their To-do, Automation, or Conversation. They sit
// here because the view is one statement; a subject with no title shows
// its kind. A question keeps its own text in `junior_questions`.
function coreBranches() {
  const todo = subqueries
    .select(headRow(sql`null::text`, titled(juniorTodos.title, "To-do")))
    .from(items)
    .leftJoin(juniorTodos, subjectTodo(items, juniorTodos))
    .where(eq(items.subjectKind, INBOX_SUBJECT_KINDS.todo));
  const automation = subqueries
    .select(
      headRow(
        sql`null::text`,
        titled(
          juniorAutomations.title,
          sql`case ${juniorAutomations.kind} when 'event' then 'Event automation' else 'Scheduled automation' end`,
        ),
      ),
    )
    .from(items)
    .leftJoin(juniorAutomations, subjectAutomation(items, juniorAutomations))
    .where(eq(items.subjectKind, INBOX_SUBJECT_KINDS.automation));
  const reply = subqueries
    .select(
      headRow(sql`null::text`, titled(juniorConversations.title, "Reply")),
    )
    .from(items)
    .leftJoin(
      juniorConversations,
      eq(juniorConversations.conversationId, items.subjectId),
    )
    .where(eq(items.subjectKind, INBOX_SUBJECT_KINDS.reply));
  return [todo, automation, reply] as const;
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
  await executor.execute(replaceView(emptyBranch().getSQL()));
}

/**
 * Rebuild the view: the core kinds, and one branch for each plugin kind.
 */
export async function buildInboxItemHeads(
  executor: Pick<JuniorSqlMigrationExecutor, "execute">,
  plugins: readonly PluginRegistration[],
): Promise<void> {
  const branches = plugins.flatMap((plugin) =>
    (plugin.inboxSubjects ?? []).map((kind) =>
      kindBranch(plugin.manifest.name, kind),
    ),
  );
  const [todo, automation, reply] = coreBranches();
  const query = unionAll(todo, automation, reply, ...branches);
  await executor.execute(replaceView(query.getSQL()));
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
