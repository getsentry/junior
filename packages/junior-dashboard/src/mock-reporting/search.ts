import {
  searchQuerySchema,
  type AutomationListItem,
  type SearchInboxItem,
  type SearchMemory,
  type SearchReport,
  type SearchTodo,
} from "@sentry/junior/api/schema";

const MOCK_SEARCH_LIMIT = 8;

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function prefixMatch(text: string, query: string): boolean {
  const textWords = words(text);
  const queryWords = words(query);
  return (
    queryWords.length > 0 &&
    queryWords.every((term) => textWords.some((word) => word.startsWith(term)))
  );
}

function matches<T extends { title: string }>(
  rows: readonly T[],
  query: string,
  text: (row: T) => string,
  lead: (row: T) => boolean = () => false,
): T[] {
  const rank = (row: T) =>
    Number(lead(row)) * 2 + Number(prefixMatch(row.title, query));
  return rows
    .filter(
      (row) => prefixMatch(row.title, query) || prefixMatch(text(row), query),
    )
    .sort((a, b) => rank(b) - rank(a))
    .slice(0, MOCK_SEARCH_LIMIT);
}

function automationText(automation: AutomationListItem): string {
  const task =
    automation.task.kind === "instruction"
      ? automation.task.instruction
      : automation.task.skill;
  return automation.kind === "event"
    ? `${task} ${automation.resource} ${automation.source}`
    : task;
}

export function mockSearchReport(
  rows: {
    automations: readonly AutomationListItem[];
    inboxItems: readonly (SearchInboxItem & { body: string })[];
    memories: readonly SearchMemory[];
    todos: readonly SearchTodo[];
  },
  params: URLSearchParams,
): SearchReport | undefined {
  const query = searchQuerySchema.safeParse(Object.fromEntries(params));
  if (!query.success) return undefined;
  const { q, sources } = query.data;
  return {
    ...(sources.includes("automations")
      ? {
          automations: matches(rows.automations, q, automationText).map(
            ({ id, kind, status, title }) => ({ id, kind, status, title }),
          ),
        }
      : undefined),
    ...(sources.includes("inboxItems")
      ? {
          inboxItems: matches(
            rows.inboxItems,
            q,
            (item) => item.body,
            (item) => item.status === "open",
          ).map(({ id, status, title }) => ({ id, status, title })),
        }
      : undefined),
    ...(sources.includes("memories")
      ? { memories: matches(rows.memories, q, (memory) => memory.title) }
      : undefined),
    ...(sources.includes("todos")
      ? {
          todos: matches(
            rows.todos,
            q,
            (todo) => todo.title,
            (todo) => todo.status === "open" || todo.status === "in_progress",
          ),
        }
      : undefined),
  };
}
