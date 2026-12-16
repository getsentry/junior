import type { InboxItemPayload } from "@sentry/junior/api/schema";
import { parsePath } from "react-router";
import {
  Check,
  CircleHelp,
  Ellipsis,
  Eye,
  GitPullRequest,
  ListTodo,
  LoaderCircle,
  MessageCircleQuestion,
  Pin,
  type LucideIcon,
} from "lucide-react";

import { ScopeTabs, type ScopeTab } from "../components/filters/ScopeTabs";
import { needsViewer, statusIndicatorState } from "../threads/StatusIndicator";
import type { Thread } from "../types";
import {
  isCodeChangeItem,
  isDecisionItem,
  isTodoItem,
  type InboxView,
} from "./inboxModel";

export type AskType = "decisions" | "other" | "prs" | "todos";

export type InboxTypeFilter = AskType | "all";

export type ThreadStateFilter =
  | "all"
  | "done"
  | "needs_you"
  | "watching"
  | "working";

type Filter<Key extends string> = {
  icon?: LucideIcon;
  key: Key;
  label: string;
};

const TYPE_PARAM = "type";
const STATE_PARAM = "state";
const PINNED_PARAM = "pinned";

const TYPE_FILTERS: readonly Filter<InboxTypeFilter>[] = [
  { icon: Ellipsis, key: "other", label: "Other" },
  { icon: GitPullRequest, key: "prs", label: "PRs" },
  { icon: MessageCircleQuestion, key: "decisions", label: "Decisions" },
  { icon: ListTodo, key: "todos", label: "To-dos" },
  { key: "all", label: "All" },
];

const STATE_FILTERS: readonly Filter<ThreadStateFilter>[] = [
  { icon: Check, key: "done", label: "Done" },
  { icon: Eye, key: "watching", label: "Watching" },
  { icon: LoaderCircle, key: "working", label: "Working" },
  { icon: CircleHelp, key: "needs_you", label: "Needs you" },
  { key: "all", label: "All" },
];

function filterSearch(search: string) {
  const params = new URLSearchParams(search);
  params.delete("item");
  return params;
}

export function withoutFilters(path: string): string {
  const { pathname = "/", search = "" } = parsePath(path);
  const params = new URLSearchParams(search);
  for (const param of [TYPE_PARAM, STATE_PARAM, PINNED_PARAM]) {
    params.delete(param);
  }
  const rest = params.toString();
  return rest ? `${pathname}?${rest}` : pathname;
}

function filterTabs<Key extends string>(
  filters: readonly Filter<Key>[],
  param: string,
  search: string,
  on: Key | undefined,
) {
  return filters.map((filter) => {
    const params = filterSearch(search);
    params.delete(PINNED_PARAM);
    if (filter.key === "all") params.delete(param);
    else params.set(param, filter.key);
    return {
      icon: filter.icon,
      key: filter.key,
      label: filter.label,
      on: filter.key === on,
      search: params.toString(),
    };
  });
}

function withPinnedTab(
  tabs: readonly (ScopeTab & { key: string })[],
  search: string,
  on: boolean,
): ScopeTab[] {
  const params = filterSearch(search);
  params.delete(TYPE_PARAM);
  params.delete(STATE_PARAM);
  params.set(PINNED_PARAM, "1");
  const pinned: ScopeTab = {
    icon: Pin,
    iconOnlyOnPhone: true,
    label: "Pinned",
    on,
    search: params.toString(),
  };
  return tabs.flatMap((tab) => (tab.key === "all" ? [pinned, tab] : [tab]));
}

export function askTypeOf(item: InboxItemPayload): AskType {
  if (isCodeChangeItem(item)) return "prs";
  if (isDecisionItem(item)) return "decisions";
  if (isTodoItem(item)) return "todos";
  return "other";
}

export function inboxTypeOf(search: URLSearchParams): InboxTypeFilter {
  const value = search.get(TYPE_PARAM);
  return TYPE_FILTERS.find((filter) => filter.key === value)?.key ?? "all";
}

export function pinnedOnlyOf(search: URLSearchParams): boolean {
  return search.get(PINNED_PARAM) === "1";
}

function InboxTypeFilters(props: {
  counts: Partial<Record<InboxTypeFilter, number>>;
  pinned: boolean;
  search: string;
  type: InboxTypeFilter;
}) {
  const tabs = filterTabs(
    TYPE_FILTERS,
    TYPE_PARAM,
    props.search,
    props.pinned ? undefined : props.type,
  )
    .filter((tab) => tab.key === "all" || tab.on || props.counts[tab.key] !== 0)
    .map((tab) => ({
      ...tab,
      count: props.counts[tab.key],
      iconOnlyOnPhone: true,
    }));
  return (
    <ScopeTabs
      label="Asks to show"
      tabs={withPinnedTab(tabs, props.search, props.pinned)}
    />
  );
}

export function threadStateOf(search: URLSearchParams): ThreadStateFilter {
  const value = search.get(STATE_PARAM);
  return STATE_FILTERS.find((filter) => filter.key === value)?.key ?? "all";
}

export function listFiltersOf(
  search: URLSearchParams,
  view: InboxView,
  signedIn: boolean,
): {
  conversationState: ThreadStateFilter;
  pinnedOnly: boolean;
  type: InboxTypeFilter;
} {
  const filters = !search.has("item");
  const pinnedOnly =
    filters &&
    signedIn &&
    (view === "inbox" || view === "conversations") &&
    pinnedOnlyOf(search);
  const others = filters && !pinnedOnly;
  return {
    conversationState:
      others && view === "conversations" ? threadStateOf(search) : "all",
    pinnedOnly,
    type: others && signedIn && view === "inbox" ? inboxTypeOf(search) : "all",
  };
}

export function inThreadState(
  conversation: Thread | undefined,
  waitsOnViewer: boolean,
  state: ThreadStateFilter,
): boolean {
  if (state === "all") return true;
  const shown = statusIndicatorState({ ...conversation });
  const current =
    (waitsOnViewer && !conversation?.archivedAt) || needsViewer(shown)
      ? "needs_you"
      : shown === "working"
        ? "working"
        : !conversation?.archivedAt && conversation?.watching
          ? "watching"
          : "done";
  return current === state;
}

export function ThreadStateFilters(props: {
  pinned?: boolean;
  search: string;
  state: ThreadStateFilter;
}) {
  const tabs = filterTabs(
    STATE_FILTERS,
    STATE_PARAM,
    props.search,
    props.pinned ? undefined : props.state,
  ).map((tab) => ({ ...tab, iconOnlyOnPhone: true }));
  return (
    <ScopeTabs
      label="Threads to show"
      tabs={
        props.pinned === undefined
          ? tabs
          : withPinnedTab(tabs, props.search, props.pinned)
      }
    />
  );
}

export function ListFilters(props: {
  conversationState: ThreadStateFilter;
  counts: Partial<Record<InboxTypeFilter, number>>;
  pinnedOnly: boolean;
  search: string;
  signedIn: boolean;
  type: InboxTypeFilter;
  view: InboxView;
}) {
  if (props.view === "inbox") {
    return props.signedIn ? (
      <InboxTypeFilters
        counts={props.counts}
        pinned={props.pinnedOnly}
        search={props.search}
        type={props.type}
      />
    ) : null;
  }
  return props.view === "conversations" ? (
    <ThreadStateFilters
      pinned={props.signedIn ? props.pinnedOnly : undefined}
      search={props.search}
      state={props.conversationState}
    />
  ) : null;
}

export function hasListFilters(view: InboxView, signedIn: boolean): boolean {
  return view === "conversations" || (view === "inbox" && signedIn);
}
