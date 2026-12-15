import type {
  AutomationListItem,
  InboxItemPayload,
  SearchAutomation,
  SearchInboxItem,
  SearchSource,
  SearchTodo,
  SpaceRefReport,
} from "@sentry/junior/api/schema";
import { cn, dashboardCountClass } from "../../styles";
import {
  CalendarClock,
  CircleCheck,
  Inbox,
  LockKeyhole,
  MessageSquare,
  SquarePen,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  COMMAND_PALETTE_LABEL,
  type CommandPaletteProps,
  type PaletteAction,
} from "./CommandPalette";
import { useLocation, useNavigate } from "react-router";

import {
  useAutomationsData,
  useCodeRepositoryThreadsData,
  useThreadsData,
  useDashboardCoreData,
} from "../../api";
import {
  FOCUS_REPLY_STATE,
  COMPOSER_PATH,
  threadPath,
} from "../../threads/threadRoutes";
import { todoStatusIcons } from "../../threads/todoStatusIcons";
import { useDebouncedValue } from "../../debouncedValue";
import { buildThreads, threadDisplayTitle } from "../../format";
import { paletteNavPages, type PalettePage } from "../../navPages";
import {
  AUTOMATION_LIST_SEARCH,
  automationSelectPath,
} from "../../pages/automations/newAutomation";
import { useInboxItemsData } from "../../inbox/queries";
import { useSearchData } from "../../search";
import { inboxViewPath } from "../../inbox/inboxModel";
import { inboxRowPath } from "../../inbox/inboxItemFormat";
import type { Thread } from "../../types";
import type { DashboardHeaderNavItem } from "./layout/DashboardHeader";
import { navItemIcon } from "../../components/layout/navIcons";
import {
  pluginPageGroupForPath,
  repositoryIdForPath,
  directorySearchSources,
  useDirectoryPaletteItems,
} from "../../components/paletteDirectories";
import type { PaletteItem } from "../../components/paletteItem";
import { MatchedLabel } from "../../components/MatchedLabel";
import { quickOpenMatch } from "../../components/quickOpenMatch";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../../components/ui/command";
import { Kbd } from "../../components/ui/kbd";
import { spacePath } from "../../spaces/spaceRoutes";
import { ThreadIcon } from "../../threads/ThreadIcon";
import { formatCompactAge } from "../../time";
import { fadeTextClass } from "../../textFade";
import { isSpaceRoot } from "../../spaces/spaceRoot";

type PageRow = {
  icon: LucideIcon;
  key: string;
  label: string;
  meta?: string | undefined;
  state?: typeof FOCUS_REPLY_STATE;
  to: string;
};

const RECENT_LIMIT = 8;
const MORE_LIMIT = 8;
const PALETTE_SEARCH_SOURCES: readonly SearchSource[] = [
  "inboxItems",
  "automations",
  "todos",
];

export function CommandPaletteDialog(props: CommandPaletteProps) {
  const { onOpenChange } = props;
  return (
    <CommandDialog
      onOpenChange={onOpenChange}
      open={props.open}
      title={COMMAND_PALETTE_LABEL}
    >
      <CommandPaletteBody
        actions={props.actions ?? []}
        activeGroup={props.activeGroup}
        currentConversationId={props.currentConversationId}
        navItems={props.navItems}
        onClose={() => onOpenChange(false)}
      />
    </CommandDialog>
  );
}

function CommandPaletteBody(props: {
  actions: PaletteAction[];
  activeGroup?: string;
  currentConversationId?: string;
  navItems: DashboardHeaderNavItem[];
  onClose(): void;
}) {
  const [query, setQuery] = useState("");
  const search = useDebouncedValue(query.trim());
  const feed = useThreadsData();
  const searched = useThreadsData(search);
  const inbox = useInboxItemsData({ forViewer: true, sort: "waiting" });
  const automations = useAutomationsData(true, AUTOMATION_LIST_SEARCH);
  const searchSources = useMemo(
    () => [
      ...PALETTE_SEARCH_SOURCES,
      ...directorySearchSources(props.navItems),
    ],
    [props.navItems],
  );
  const sourcesSearched = useSearchData(search, searchSources);
  const viewer = useDashboardCoreData().data?.me.user;
  const navPages = useMemo(
    () =>
      paletteNavPages({
        email: viewer?.email,
        isAdmin: viewer?.isAdmin === true,
        navItems: props.navItems,
      }),
    [props.navItems, viewer?.email, viewer?.isAdmin],
  );
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const repositorySearched = useCodeRepositoryThreadsData(
    search ? repositoryIdForPath(pathname) : undefined,
    search,
  );
  const activeGroup =
    props.activeGroup ?? pluginPageGroupForPath(props.navItems, pathname);
  const searchedCurrent =
    Boolean(search) && query.trim() === search && !searched.isPlaceholderData;
  const sourcesSearchedCurrent =
    Boolean(search) &&
    query.trim() === search &&
    !sourcesSearched.isPlaceholderData;
  const directories = useDirectoryPaletteItems({
    activeGroup,
    threadId: props.currentConversationId,
    navItems: props.navItems,
    pathname,
    query: query.trim(),
    search,
    searched: sourcesSearchedCurrent ? sourcesSearched.data : undefined,
  });
  const list = useRef<HTMLDivElement>(null);
  const repositorySearchedCurrent =
    Boolean(search) &&
    query.trim() === search &&
    !repositorySearched.isPlaceholderData;
  const items = useMemo(
    () =>
      paletteItems({
        actions: props.actions,
        activeGroup,
        automations: automations.data?.automations ?? [],
        automationsSearched: sourcesSearchedCurrent
          ? (sourcesSearched.data?.automations ?? [])
          : [],
        currentConversationId: props.currentConversationId,
        directories: directories.items,
        feed: buildThreads(feed.data?.threads ?? []),
        inbox: inbox.items,
        inboxSearched: sourcesSearchedCurrent
          ? (sourcesSearched.data?.inboxItems ?? [])
          : [],
        navItems: props.navItems,
        navPages,
        query: query.trim(),
        repositorySearched: repositorySearchedCurrent
          ? buildThreads(repositorySearched.data?.threads ?? [])
          : [],
        searched: searchedCurrent
          ? buildThreads(searched.data?.threads ?? [])
          : [],
        todosSearched: sourcesSearchedCurrent
          ? (sourcesSearched.data?.todos ?? [])
          : [],
      }),
    [
      automations.data?.automations,
      feed.data?.threads,
      inbox.items,
      directories.items,
      navPages,
      activeGroup,
      props.actions,
      props.currentConversationId,
      props.navItems,
      query,
      repositorySearched.data?.threads,
      repositorySearchedCurrent,
      searched.data?.threads,
      searchedCurrent,
      sourcesSearched.data,
      sourcesSearchedCurrent,
    ],
  );
  useEffect(() => {
    list.current
      ?.querySelector('[cmdk-item][data-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [items]);

  const groups = [...new Set(items.map((item) => item.group))].map(
    (group) => [group, items.filter((item) => item.group === group)] as const,
  );
  const searching =
    query.trim() !== search ||
    [searched, sourcesSearched, repositorySearched].some(
      (read) => read.isFetching,
    ) ||
    directories.fetching;

  return (
    <Command loop shouldFilter={false} vimBindings={false}>
      <CommandInput
        aria-label="Thread or page"
        onValueChange={setQuery}
        placeholder="Search threads, Inbox, automations, and more…"
        spellCheck={false}
        value={query}
      >
        <Kbd className="max-sm:hidden">esc</Kbd>
      </CommandInput>
      <CommandList ref={list}>
        <CommandEmpty>{searching ? "Searching…" : "No matches."}</CommandEmpty>
        {groups.map(([group, groupItems]) => (
          <CommandGroup heading={group} key={group}>
            {groupItems.map((item) => {
              return (
                <CommandItem
                  key={item.id}
                  onSelect={() => {
                    props.onClose();
                    if (item.run) item.run();
                    else void navigate(item.to, { state: item.state });
                  }}
                  value={item.id}
                >
                  {item.space ? (
                    <ThreadIcon
                      iconId={item.space.id}
                      name={item.space.name}
                      size="sm"
                      visibility={item.space.visibility}
                    />
                  ) : (
                    <item.icon aria-hidden="true" />
                  )}
                  <span className={cn(fadeTextClass, "flex-1")}>
                    <MatchedLabel label={item.label} matches={item.matches} />
                  </span>
                  {item.meta ? (
                    <span className={cn("text-xs", dashboardCountClass)}>
                      {item.meta}
                    </span>
                  ) : null}
                </CommandItem>
              );
            })}
          </CommandGroup>
        ))}
      </CommandList>
    </Command>
  );
}

function paletteItems(input: {
  actions: PaletteAction[];
  activeGroup?: string;
  automations: AutomationListItem[];
  automationsSearched: SearchAutomation[];
  currentConversationId?: string;
  directories: PaletteItem[];
  feed: Thread[];
  inbox: InboxItemPayload[];
  inboxSearched: SearchInboxItem[];
  navItems: DashboardHeaderNavItem[];
  navPages: PalettePage[];
  query: string;
  repositorySearched: Thread[];
  searched: Thread[];
  todosSearched: SearchTodo[];
}): PaletteItem[] {
  const others = (conversations: Thread[]) =>
    conversations.filter(
      (conversation) => conversation.id !== input.currentConversationId,
    );
  const pages: PageRow[] = [
    {
      icon: SquarePen,
      key: "new-conversation",
      label: "New thread",
      state: FOCUS_REPLY_STATE,
      to: COMPOSER_PATH,
    },
    ...input.navItems.map((item) => ({
      icon: navItemIcon(item.key),
      key: item.key,
      label: item.label,
      to: item.to,
    })),
    ...(input.query
      ? input.navPages.map((page) => ({
          icon: navItemIcon(page.area?.key ?? page.key),
          key: page.key,
          label: page.label,
          meta: page.area?.label,
          to: page.to,
        }))
      : []),
  ];
  const pageItem = (page: PageRow): PaletteItem => ({
    group: "Go to",
    icon: page.icon,
    id: `page-${page.key}`,
    label: page.label,
    meta: page.meta,
    score: 0,
    state: page.state,
    to: page.to,
  });
  const actionItem = (action: PaletteAction): PaletteItem => ({
    group: "Actions",
    icon: action.icon,
    id: `action-${action.id}`,
    label: action.label,
    meta: action.shortcut,
    run: action.run,
    score: 0,
  });
  const query = input.query || undefined;
  const lead = (
    tabRows: Record<string, PaletteItem[]>,
    rest: PaletteItem[][],
  ) => {
    const all = [...rest.flat(), ...input.directories];
    const group = input.activeGroup;
    if (!group) return all;
    const first = (
      tabRows[group] ?? all.filter((row) => row.group === group)
    ).map((row) => ({ ...row, group }));
    return [
      ...first,
      ...all.filter((row) => !first.some((item) => item.id === row.id)),
    ];
  };

  if (!query) {
    const recent = others(input.feed)
      .sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt))
      .slice(0, RECENT_LIMIT)
      .map((conversation) => threadItem(conversation, "Recent"));
    return lead(
      {
        Automations: input.automations
          .slice(0, RECENT_LIMIT)
          .map((automation) => automationItem(automation)),
        Threads: recent,
        Inbox: input.inbox
          .slice(0, RECENT_LIMIT)
          .map((item) => inboxItem(item)),
      },
      [recent, input.actions.map(actionItem), pages.map(pageItem)],
    );
  }

  const ranked = (rows: PaletteItem[]) =>
    rows.filter((row) => row.score > 0).sort((a, b) => b.score - a.score);
  const inRepository = new Set(
    input.repositorySearched.map((conversation) => conversation.id),
  );
  const conversations = [
    ...others(input.repositorySearched).map((conversation) => {
      const item = threadItem(conversation, "Threads", query);
      return { ...item, score: Math.max(item.score, 1) };
    }),
    ...ranked(
      others(input.feed)
        .filter((conversation) => !inRepository.has(conversation.id))
        .map((conversation) => threadItem(conversation, "Threads", query)),
    ),
  ];
  const matchedPages = ranked(
    [...input.actions.map(actionItem), ...pages.map(pageItem)].map((item) => {
      const match = quickOpenMatch(item.label, query);
      return { ...item, matches: match?.indices, score: match?.score ?? 0 };
    }),
  );
  const shown = new Set([
    ...input.feed.map((conversation) => conversation.id),
    ...inRepository,
  ]);
  const matchedSpaces = others(input.searched).flatMap((conversation) =>
    isSpaceRoot(conversation) && conversation.space
      ? [spaceItem(conversation, conversation.space, query)]
      : [],
  );
  const more = others(input.searched)
    .filter(
      (conversation) =>
        !isSpaceRoot(conversation) && !shown.has(conversation.id),
    )
    .slice(0, MORE_LIMIT)
    .map((conversation) => threadItem(conversation, "More threads", query));
  const matchedInbox = input.inboxSearched
    .filter((item) => item.status === "open")
    .map((item) => inboxItem(item, query));
  const matchedDone = input.inboxSearched
    .filter((item) => item.status !== "open")
    .map((item) => doneItem(item, query));
  const isOpenTodo = (todo: SearchTodo) =>
    todo.status === "open" || todo.status === "in_progress";
  const matchedTodos = input.todosSearched
    .filter(isOpenTodo)
    .map((todo) => todoItem(todo, "To-dos", query));
  const matchedDoneTodos = input.todosSearched
    .filter((todo) => !isOpenTodo(todo))
    .map((todo) => todoItem(todo, "Done", query));
  const matchedAutomations = input.automationsSearched.map((automation) =>
    automationItem(automation, query),
  );
  const pagesFirst =
    (matchedPages[0]?.score ?? 0) > (conversations[0]?.score ?? 0);
  return lead(
    {
      Automations: matchedAutomations,
      Threads: conversations,
      Inbox: matchedInbox,
    },
    [
      ...(pagesFirst
        ? [matchedPages, conversations]
        : [conversations, matchedPages]),
      matchedSpaces,
      matchedInbox,
      matchedTodos,
      matchedDone,
      matchedDoneTodos,
      matchedAutomations,
      more,
    ],
  );
}

type PaletteInboxItem = Pick<InboxItemPayload, "id" | "status" | "title">;

function inboxItem(item: PaletteInboxItem, query?: string): PaletteItem {
  const match = query ? quickOpenMatch(item.title, query) : undefined;
  return {
    group: "Inbox",
    icon: Inbox,
    id: `inbox-item-${item.id}`,
    label: item.title,
    matches: match?.indices,
    score: match?.score ?? 0,
    to: inboxRowPath(item),
  };
}

function doneItem(item: PaletteInboxItem, query?: string): PaletteItem {
  const match = query ? quickOpenMatch(item.title, query) : undefined;
  return {
    group: "Done",
    icon: CircleCheck,
    id: `done-item-${item.id}`,
    label: item.title,
    matches: match?.indices,
    score: match?.score ?? 1,
    to: inboxViewPath("done", { itemId: item.id }),
  };
}

function todoItem(
  todo: SearchTodo,
  group: "Done" | "To-dos",
  query: string,
): PaletteItem {
  const match = quickOpenMatch(todo.title, query);
  return {
    group,
    icon: todoStatusIcons[todo.status],
    id: `todo-${todo.threadId}-${todo.id}`,
    label: todo.title,
    matches: match?.indices,
    meta: group === "Done" ? "To-do" : undefined,
    score: match?.score ?? 1,
    to: threadPath(todo.threadId),
  };
}

function automationItem(
  automation: Pick<AutomationListItem, "id" | "kind" | "status" | "title">,
  query?: string,
): PaletteItem {
  const match = query ? quickOpenMatch(automation.title, query) : undefined;
  return {
    group: "Automations",
    icon: automation.kind === "scheduled" ? CalendarClock : Zap,
    id: `automation-${automation.id}`,
    label: automation.title,
    matches: match?.indices,
    score: match?.score ?? 0,
    to: automationSelectPath(automation),
  };
}

function spaceItem(
  root: Thread,
  space: SpaceRefReport,
  query: string,
): PaletteItem {
  const match = quickOpenMatch(space.name, query);
  return {
    group: "Spaces",
    id: `space-${space.id}`,
    label: space.name,
    matches: match?.indices,
    meta: root.archivedAt ? "Archived" : undefined,
    score: match?.score ?? 1,
    space: { ...space, visibility: root.visibility },
    to: spacePath(space.id),
  };
}

function threadItem(
  conversation: Thread,
  group: string,
  query?: string,
): PaletteItem {
  const label = threadDisplayTitle(conversation);
  const match = query ? quickOpenMatch(label, query) : undefined;
  return {
    group,
    icon: conversation.visibility === "private" ? LockKeyhole : MessageSquare,
    id: `conversation-${conversation.id}`,
    label,
    matches: match?.indices,
    meta: conversation.archivedAt
      ? "Archived"
      : formatCompactAge(conversation.lastSeenAt),
    score: match?.score ?? 0,
    state: FOCUS_REPLY_STATE,
    to: threadPath(conversation.id),
  };
}
