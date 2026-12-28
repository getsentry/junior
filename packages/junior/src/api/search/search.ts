import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { User } from "@sentry/junior-plugin-api";
import {
  searchAutomationsForViewer,
  type AutomationSearchMatch,
} from "@/automations/search";
import {
  searchInboxItemsForUser,
  type InboxItemSearchMatch,
} from "@/inbox/search";
import {
  searchPublicMemories,
  type MemorySearchMatch,
} from "@/chat/memory/search";
import {
  searchTodosForViewer,
  type TodoSearchMatch,
} from "@/chat/todos/search";
import { parseTypedQuery } from "@/search/typed-query";

const OMNI_SEARCH_SOURCE_LIMIT = 8;

export type OmniSearchSource =
  | "automations"
  | "inboxItems"
  | "memories"
  | "todos";

export type OmniSearchResults = {
  automations?: AutomationSearchMatch[];
  inboxItems?: InboxItemSearchMatch[];
  memories?: MemorySearchMatch[];
  todos?: TodoSearchMatch[];
};

export async function omniSearch(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  input: {
    sources: readonly OmniSearchSource[];
    text: string;
    viewer: User;
  },
): Promise<OmniSearchResults> {
  const query = parseTypedQuery(input.text);
  const wants = (source: OmniSearchSource) => input.sources.includes(source);
  const [automations, inboxItems, memories, todos] = await Promise.all([
    query && wants("automations")
      ? searchAutomationsForViewer(
          app,
          input.viewer,
          query,
          OMNI_SEARCH_SOURCE_LIMIT,
        )
      : [],
    query && wants("inboxItems")
      ? searchInboxItemsForUser(
          app,
          input.viewer,
          query,
          OMNI_SEARCH_SOURCE_LIMIT,
        )
      : [],
    query && wants("memories")
      ? searchPublicMemories(app, input.text, OMNI_SEARCH_SOURCE_LIMIT)
      : [],
    query && wants("todos")
      ? searchTodosForViewer(app, input.viewer, query, OMNI_SEARCH_SOURCE_LIMIT)
      : [],
  ]);
  return {
    ...(wants("automations") ? { automations } : undefined),
    ...(wants("inboxItems") ? { inboxItems } : undefined),
    ...(wants("memories") ? { memories } : undefined),
    ...(wants("todos") ? { todos } : undefined),
  };
}
