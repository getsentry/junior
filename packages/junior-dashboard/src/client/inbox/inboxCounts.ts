import type { InboxItemPayload } from "@sentry/junior/api/schema";

import { askTypeOf, type AskType, type InboxTypeFilter } from "./inboxFilters";
import { isCodeChangeItem, isDecisionItem, isTodoItem } from "./inboxModel";
import { itemNeedsViewer } from "./inboxItemFormat";

type WaitingCounts = {
  codeChanges: number;
  decisions: number;
  needsViewer: number;
  todos: number;
};

export type TodoCounts = Partial<Record<InboxTypeFilter, number>>;

export function inboxCounts(input: {
  hasMore: boolean;
  known: readonly InboxItemPayload[];
  loaded: readonly InboxItemPayload[] | undefined;
  server: WaitingCounts | undefined;
  todo: readonly InboxItemPayload[];
}): TodoCounts {
  const { loaded, server, todo } = input;
  if (!loaded) return {};
  const shown = (type: AskType) =>
    todo.filter((item) => askTypeOf(item) === type).length;
  const last = loaded.at(-1);
  if (!input.hasMore || !last || !itemNeedsViewer(last)) {
    return {
      all: todo.length,
      decisions: shown("decisions"),
      other: shown("other"),
      prs: shown("prs"),
      todos: shown("todos"),
    };
  }
  if (!server) return {};
  const waiting = input.known.filter(itemNeedsViewer);
  const past = (
    counted: number,
    inCount: (item: InboxItemPayload) => boolean,
  ) => Math.max(0, counted - waiting.filter(inCount).length);
  const all = todo.length + past(server.needsViewer, () => true);
  const prs = shown("prs") + past(server.codeChanges, isCodeChangeItem);
  const todos = shown("todos") + past(server.todos, isTodoItem);
  const decisions = Math.max(
    shown("decisions"),
    Math.min(
      all - prs - todos - shown("other"),
      shown("decisions") + past(server.decisions, isDecisionItem),
    ),
  );
  return {
    all,
    decisions,
    other: Math.max(0, all - prs - decisions - todos),
    prs,
    todos,
  };
}
