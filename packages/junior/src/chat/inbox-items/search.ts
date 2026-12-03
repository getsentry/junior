import type { AppContext } from "@/app/context-types";
import type { User } from "@sentry/junior-plugin-api";
import { and, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { alias, union } from "drizzle-orm/pg-core";
import {
  juniorAutomations,
  juniorCodeChanges,
  juniorInboxItemHeads,
  juniorInboxItems,
  juniorQuestions,
  juniorTodos,
} from "@/db/schema";
import {
  automationFuzzyTitle,
  automationSearchDocument,
} from "@/db/schema/automations";
import { codeChangeSearchDocument } from "@/db/schema/code";
import {
  inboxItemFuzzyTitle,
  inboxItemSearchDocument,
} from "@/db/schema/inbox-items";
import {
  questionFuzzyTitle,
  questionSearchDocument,
} from "@/db/schema/questions";
import { todoFuzzyTitle, todoSearchDocument } from "@/db/schema/todos";
import { rankSearchMatches, scoredSearchMatches } from "@/search/match-ranking";
import {
  fuzzyMatch,
  fuzzyRank,
  prefixMatch,
  prefixRank,
  SEARCH_RANK_WINDOW,
} from "@/search/text-match";
import type { TypedQuery } from "@/search/typed-query";
import {
  inboxItemForUser,
  inboxItemReaderForUser,
  inboxItemVisibleTo,
} from "./access";
import { joinInboxItemOwner } from "./owner";
import { inboxItemHead, inboxItemHeadline } from "./subject-heads";
import {
  subjectAutomation,
  subjectCodeChange,
  subjectQuestion,
  subjectTodo,
} from "./subject-joins";
import { subjectRecordKinds } from "./subject-links";

/** An Inbox item that matches a search. */
export type InboxItemSearchMatch = Pick<
  typeof juniorInboxItems.$inferSelect,
  "id" | "status"
> & { title: string };

/**
 * Find the items of the viewer's own Inbox, open and closed, as the Inbox
 * shows them. A word of the title or body starts with each word of the
 * query, or the title is close to the query despite a typo. A question
 * item matches on its question's title and body. An item whose subject is
 * a code change, a To-do, or an Automation also matches on its subject's
 * title. Open items come first, each group best match first. Reads the GIN
 * search and trigram indexes of Inbox items, questions, To-dos, and
 * Automations, and `junior_code_changes_search_idx`.
 */
export async function searchInboxItemsForUser(
  app: Pick<AppContext, "plugins" | "sql">,
  viewer: User,
  query: TypedQuery,
  limit: number,
): Promise<InboxItemSearchMatch[]> {
  const db = app.sql.db();
  const items = juniorInboxItems;
  // Search finds closed items too.
  const statuses = ["open", "done", "dismissed"] as const;
  const visible = and(
    inboxItemVisibleTo(inboxItemReaderForUser(viewer), statuses),
    inboxItemForUser(viewer.id, statuses),
  );
  // The newest matches, before any is ranked.
  const ownMatches = joinInboxItemOwner(
    db.select({ id: items.id }).from(items).$dynamic(),
  )
    .where(
      and(
        or(
          prefixMatch(inboxItemSearchDocument(items), query),
          fuzzyMatch(inboxItemFuzzyTitle(items), query),
        ),
        visible,
      ),
    )
    .orderBy(desc(items.updatedAt), desc(items.id))
    .limit(SEARCH_RANK_WINDOW);
  const questionMatches = joinInboxItemOwner(
    db
      .select({ id: items.id })
      .from(juniorQuestions)
      .innerJoin(items, subjectQuestion(items, juniorQuestions))
      .$dynamic(),
  )
    .where(
      and(
        or(
          prefixMatch(questionSearchDocument(juniorQuestions), query),
          fuzzyMatch(questionFuzzyTitle(juniorQuestions), query),
        ),
        visible,
      ),
    )
    .orderBy(desc(items.updatedAt), desc(items.id))
    .limit(SEARCH_RANK_WINDOW);
  // An item stores no copy of its To-do's or Automation's title, so their
  // indexes find it.
  const todoMatches = joinInboxItemOwner(
    db
      .select({ id: items.id })
      .from(juniorTodos)
      .innerJoin(items, subjectTodo(items, juniorTodos))
      .$dynamic(),
  )
    .where(
      and(
        or(
          prefixMatch(todoSearchDocument(juniorTodos), query),
          fuzzyMatch(todoFuzzyTitle(juniorTodos), query),
        ),
        visible,
      ),
    )
    .orderBy(desc(items.updatedAt), desc(items.id))
    .limit(SEARCH_RANK_WINDOW);
  const automationMatches = joinInboxItemOwner(
    db
      .select({ id: items.id })
      .from(juniorAutomations)
      .innerJoin(items, subjectAutomation(items, juniorAutomations))
      .$dynamic(),
  )
    .where(
      and(
        or(
          prefixMatch(automationSearchDocument(juniorAutomations), query),
          fuzzyMatch(automationFuzzyTitle(juniorAutomations), query),
        ),
        visible,
      ),
    )
    .orderBy(desc(items.updatedAt), desc(items.id))
    .limit(SEARCH_RANK_WINDOW);
  // Each code change kind searches its objects through the code change
  // index, so a pull request title finds its item, and the item stores no
  // copy of the title.
  const kinds = subjectRecordKinds(app.plugins, "codeChange");
  const subjectMatches = joinInboxItemOwner(
    db
      .select({ id: items.id })
      .from(juniorCodeChanges)
      .innerJoin(items, subjectCodeChange(items, juniorCodeChanges))
      .$dynamic(),
  )
    .where(
      and(
        prefixMatch(codeChangeSearchDocument(juniorCodeChanges), query),
        inArray(items.subjectKind, kinds),
        visible,
      ),
    )
    .orderBy(desc(items.updatedAt), desc(items.id))
    .limit(SEARCH_RANK_WINDOW);
  const candidates = (
    kinds.length
      ? union(
          ownMatches,
          questionMatches,
          todoMatches,
          automationMatches,
          subjectMatches,
        )
      : union(ownMatches, questionMatches, todoMatches, automationMatches)
  ).as("inbox_item_candidates");
  const item = alias(juniorInboxItems, "inbox_item");
  const question = alias(juniorQuestions, "inbox_item_question");
  const change = alias(juniorCodeChanges, "inbox_item_change");
  const todo = alias(juniorTodos, "inbox_item_todo");
  const automation = alias(juniorAutomations, "inbox_item_automation");
  const head = juniorInboxItemHeads;
  // A question item has no text of its own, so its question's text counts.
  const document = sql`coalesce(${questionSearchDocument(question)}, ${inboxItemSearchDocument(item)})`;
  // An item has at most one of these subjects. An Automation's text is
  // never null, so it counts only when the item's subject is one.
  const ofAutomation = (text: SQL) =>
    sql`case when ${automation.id} is not null then ${text} end`;
  const subjectDocument = sql`coalesce(${codeChangeSearchDocument(change)}, ${todoSearchDocument(todo)}, ${ofAutomation(automationSearchDocument(automation))})`;
  const title = sql`coalesce(${questionFuzzyTitle(question)}, ${todoFuzzyTitle(todo)}, ${ofAutomation(automationFuzzyTitle(automation))}, ${inboxItemFuzzyTitle(item)})`;
  const rows = await db
    .select({
      changeLexical: prefixRank(subjectDocument, query),
      changeMatched: prefixMatch(subjectDocument, query),
      fuzzy: fuzzyRank(title, query),
      fuzzyMatched: fuzzyMatch(title, query),
      id: item.id,
      lexical: prefixRank(document, query),
      lexicalMatched: prefixMatch(document, query),
      status: item.status,
      title: sql<string>`coalesce(${question.title}, ${item.title}, '')`,
      ask: head.ask,
      name: head.name,
      updatedAt: item.updatedAt,
    })
    .from(candidates)
    .innerJoin(item, eq(item.id, candidates.id))
    .leftJoin(question, subjectQuestion(item, question))
    .leftJoin(
      change,
      and(
        subjectCodeChange(item, change),
        kinds.length ? inArray(item.subjectKind, kinds) : sql`false`,
      ),
    )
    .leftJoin(todo, subjectTodo(item, todo))
    .leftJoin(automation, subjectAutomation(item, automation))
    .leftJoin(head, eq(head.itemId, item.id));
  const ranked = rankSearchMatches(
    scoredSearchMatches(rows, {
      fuzzy: (row) => (row.fuzzyMatched ? Number(row.fuzzy) : undefined),
      // The better of the item's own text and its subject's title.
      lexical: (row) => {
        const own = row.lexicalMatched ? Number(row.lexical) : undefined;
        const subject = row.changeMatched
          ? Number(row.changeLexical)
          : undefined;
        return own === undefined || subject === undefined
          ? (own ?? subject)
          : Math.max(own, subject);
      },
    }),
    {
      key: (row) => row.id,
      tiebreak: (left, right) =>
        right.updatedAt.getTime() - left.updatedAt.getTime() ||
        right.id.localeCompare(left.id),
    },
  );
  return [
    ...ranked.filter((row) => row.status === "open"),
    ...ranked.filter((row) => row.status !== "open"),
  ]
    .slice(0, limit)
    .map((row) => ({
      id: row.id,
      status: row.status,
      title: inboxItemHeadline({ ...inboxItemHead(row), title: row.title }),
    }));
}
