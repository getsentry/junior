import {
  inboxItemQuestion,
  type AutomationListItem,
  type InboxItemPayload,
} from "@sentry/junior/api/schema";
import { parsePath } from "react-router";

import { codeChangeAsk } from "./codeChangeHead";
import {
  type InboxBundle,
  inboxBundles,
  itemNeedsViewer,
  itemStackKey,
  itemUpForGrabs,
  inboxItemStatusLabel,
} from "./inboxItemFormat";

export type InboxView =
  | "conversations"
  | "decisions"
  | "done"
  | "inbox"
  | "snoozed";

const INBOX_VIEWS: readonly InboxView[] = [
  "conversations",
  "decisions",
  "done",
  "inbox",
  "snoozed",
];

export const INBOX_VIEW_LABELS: Record<InboxView, string> = {
  conversations: "Threads",
  decisions: "Decisions",
  done: "Done",
  inbox: "Inbox",
  snoozed: "Snoozed",
};

export function parseInboxView(value: string | null): InboxView {
  return INBOX_VIEWS.find((view) => view === value) ?? "inbox";
}

export function inboxViewOfPath(path: string): InboxView {
  return parseInboxView(
    new URLSearchParams(parsePath(path).search).get("view"),
  );
}

export function inboxViewPath(
  view: InboxView,
  options: { itemId?: string; snooze?: boolean } = {},
): string {
  const params = new URLSearchParams();
  if (view !== "inbox" || options.itemId) params.set("view", view);
  if (options.itemId) params.set("item", options.itemId);
  if (options.itemId && options.snooze) params.set("snooze", "1");
  const search = params.toString();
  return search ? `/inbox?${search}` : "/inbox";
}

export function isCodeChangeItem(item: InboxItemPayload): boolean {
  return (
    item.subject?.objectType === "code_change" &&
    item.subject.kind.includes(":")
  );
}

export function isDecisionItem(item: InboxItemPayload): boolean {
  return Boolean(inboxItemQuestion(item.request));
}

export function isTodoItem(item: InboxItemPayload): boolean {
  return item.todoId !== undefined;
}

export function itemsInView(
  items: readonly InboxItemPayload[],
  view: "decisions" | "prs",
): InboxItemPayload[] {
  return items.filter(view === "prs" ? isCodeChangeItem : isDecisionItem);
}

export function singleRow(item: InboxItemPayload): InboxBundle {
  return {
    threadId: item.rootThreadId,
    items: [item],
    key: item.id,
    needsYou: itemNeedsViewer(item),
    newest: item,
    waitingSince: item.createdAt,
  };
}

function queueOrder(a: InboxBundle, b: InboxBundle): number {
  return (
    Number(b.needsYou) - Number(a.needsYou) ||
    Date.parse(a.waitingSince) - Date.parse(b.waitingSince) ||
    a.key.localeCompare(b.key)
  );
}

export function viewRows(
  items: readonly InboxItemPayload[],
  view: "decisions" | "prs",
): InboxBundle[] {
  return itemsInView(items, view).map(singleRow).sort(queueOrder);
}

export function foldNotices(items: readonly InboxItemPayload[]): {
  folded: ReadonlyMap<string, InboxItemPayload[]>;
  shown: InboxItemPayload[];
} {
  const subjectKeys = (item: InboxItemPayload) =>
    [item.subject?.id, item.subject?.url].filter(
      (key): key is string => key !== undefined,
    );
  const hosts = new Map<string, InboxItemPayload>();
  for (const item of [...items].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  )) {
    if (item.status !== "open" || item.kind !== "action") continue;
    for (const key of subjectKeys(item))
      if (!hosts.has(key)) hosts.set(key, item);
  }
  const folded = new Map<string, InboxItemPayload[]>();
  const shown = items.filter((item) => {
    if (item.status !== "open" || item.kind !== "notice") return true;
    const host = subjectKeys(item)
      .map((key) => hosts.get(key))
      .find(Boolean);
    if (!host) return true;
    folded.set(host.id, [...(folded.get(host.id) ?? []), item]);
    return false;
  });
  return { folded, shown };
}

export function fyiRows(items: readonly InboxItemPayload[]): InboxBundle[] {
  return inboxBundles(
    items.filter((item) => item.status === "open" && item.kind === "notice"),
  ).sort(
    (a, b) =>
      Date.parse(b.newest.createdAt) - Date.parse(a.newest.createdAt) ||
      a.key.localeCompare(b.key),
  );
}

export function foldedNoticeLabel(notice: InboxItemPayload): string {
  return notice.title.split(" · ")[0] || notice.title;
}

type InboxSection = { key: string; label: string; rows: InboxBundle[] };

export const TIME_SECTIONS = [
  { key: "today", label: "Today" },
  { key: "week", label: "This week" },
  { key: "earlier", label: "Earlier" },
] as const;

export function timeSectionAt(iso: string, nowMs: number): string {
  const at = Date.parse(iso);
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  if (at >= startOfToday.getTime()) return "today";
  if (at >= startOfToday.getTime() - 6 * 86_400_000) return "week";
  return "earlier";
}

export function timeGroups<Row>(
  rows: readonly Row[],
  timeOf: (row: Row) => string,
  nowMs: number,
) {
  return TIME_SECTIONS.map((section) => ({
    ...section,
    rows: rows.filter(
      (row) => timeSectionAt(timeOf(row), nowMs) === section.key,
    ),
  })).filter((section) => section.rows.length > 0);
}

export function doneSections(
  items: readonly InboxItemPayload[],
  nowMs: number,
): { items: InboxItemPayload[]; key: string; label: string }[] {
  return TIME_SECTIONS.map((section) => ({
    ...section,
    items: items.filter(
      (item) =>
        timeSectionAt(item.closedAt ?? item.updatedAt, nowMs) === section.key,
    ),
  })).filter((section) => section.items.length > 0);
}

const PULL_REQUEST_STATES = ["Review requested", "Ready to merge"] as const;

function pullRequestState(
  item: InboxItemPayload,
): (typeof PULL_REQUEST_STATES)[number] | "Other" {
  if (!isCodeChangeItem(item)) return "Other";
  const state = codeChangeAsk(item);
  return PULL_REQUEST_STATES.find((known) => known === state) ?? "Other";
}

const PULL_REQUEST_STATE_TEXT: Record<
  (typeof PULL_REQUEST_STATES)[number],
  RegExp
> = {
  "Ready to merge": /^#\d+ is approved, and GitHub says that it can merge\.$/,
  "Review requested": /^GitHub asks you to review #\d+\.$/,
};

export function legacyTextRepeatsHead(
  item: InboxItemPayload,
  text: string,
): boolean {
  const state = pullRequestState(item);
  return state !== "Other" && PULL_REQUEST_STATE_TEXT[state].test(text.trim());
}

export function inboxItemKind(item: InboxItemPayload): string {
  if (item.status !== "open") return inboxItemStatusLabel(item);
  if (item.todoId !== undefined) return "To do for you";
  if (item.kind === "notice") return "FYI";
  if (inboxItemQuestion(item.request)) return "Question";
  const state = pullRequestState(item);
  return state === "Other" ? "Approval" : state;
}

function byThread(
  rows: readonly InboxBundle[],
  titleOf: (threadId: string | undefined) => string | undefined,
): InboxSection[] {
  const groups = new Map<string, InboxBundle[]>();
  for (const row of rows) {
    const key = itemStackKey(row.newest);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const oldest = (group: InboxBundle[]) =>
    Math.min(...group.map((row) => Date.parse(row.waitingSince)));
  return [...groups]
    .sort(
      ([aId, a], [bId, b]) => oldest(a) - oldest(b) || aId.localeCompare(bId),
    )
    .map(([key, group]) => ({
      key: `c:${key}`,
      label:
        titleOf(group[0]!.threadId) ??
        group[0]!.newest.subject.object?.title ??
        "Untitled",
      rows: group,
    }));
}

export function viewSections(
  rows: readonly InboxBundle[],
  titleOf: (threadId: string | undefined) => string | undefined,
): InboxSection[] {
  return byThread(rows, titleOf).filter((section) => section.rows.length > 0);
}

type AutomationAttentionGroup =
  | "Blocked"
  | "Trigger unavailable"
  | "Last run failed or blocked";

export function automationAttentionGroup(
  automation: AutomationListItem,
): AutomationAttentionGroup {
  if (automation.status === "blocked") return "Blocked";
  if (automation.kind === "event" && automation.trigger.problems.length > 0)
    return "Trigger unavailable";
  return "Last run failed or blocked";
}

export function sweepOf(rows: readonly InboxBundle[]): InboxItemPayload[] {
  return rows
    .flatMap((row) => row.items)
    .filter(
      (item) => item.status === "open" && item.kind === "notice" && item.canAct,
    );
}

export function fyiCount(count: number): string {
  return `${count} FYI${count === 1 ? "" : "s"}`;
}

export function itemRowSubtitle(
  item: Partial<Pick<InboxItemPayload, "subject">> &
    Pick<InboxItemPayload, "title">,
  conversationTitle: string | undefined,
): string | undefined {
  const subject = item.subject?.object?.title;
  const tail = subject ? / \(([^()]+)\)$/.exec(subject) : null;
  const about =
    subject && tail && item.title.includes(tail[1]!)
      ? subject.slice(0, tail.index)
      : subject;
  const parts = [...new Set([about, conversationTitle])].filter(
    (part): part is string => Boolean(part) && part !== item.title,
  );
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export function childOf(
  rootTitle: string | undefined,
  item: Pick<InboxItemPayload, "addedByLabel">,
): string | undefined {
  const child = item.addedByLabel;
  if (!child || !rootTitle || child === rootTitle) return child ?? rootTitle;
  return `${rootTitle} › ${child}`;
}

function linkedInboxRowKey(
  item: InboxItemPayload,
  rows: { grabs: readonly InboxBundle[]; todo: readonly InboxBundle[] },
): string | undefined {
  const rowIn = (prefix: string, bundles: readonly InboxBundle[]) =>
    bundles.some((bundle) => itemStackKey(bundle.newest) === itemStackKey(item))
      ? `${prefix}:${item.id}`
      : undefined;
  const grab = rowIn("grabs", rows.grabs);
  return (
    (itemUpForGrabs(item) ? grab : undefined) ??
    rowIn("todo", rows.todo) ??
    grab
  );
}

export function linkedRowOf(
  view: InboxView,
  linkedId: string | undefined,
  rows: {
    awake: readonly InboxItemPayload[];
    done: readonly InboxItemPayload[];
    foldedNotices: ReadonlyMap<string, readonly InboxItemPayload[]>;
    grabs: readonly InboxBundle[];
    snoozed: readonly InboxBundle[];
    todo: readonly InboxBundle[];
  },
): {
  key?: string;
  open?: InboxItemPayload;
  rowItemId?: string;
  snoozedKey?: string;
} {
  if (!linkedId) return {};
  const hostId = [...rows.foldedNotices].find(([, notices]) =>
    notices.some((notice) => notice.id === linkedId),
  )?.[0];
  const rowItemId = hostId ?? linkedId;
  const snoozedRow = rows.snoozed.find((row) =>
    row.items.some((item) => item.id === rowItemId),
  );
  const snoozedKey = snoozedRow ? rowItemId : undefined;
  const open = rows.awake.find((item) => item.id === rowItemId);
  const key = (() => {
    if (view === "snoozed") return snoozedKey;
    if (view === "done")
      return rows.done.some((item) => item.id === linkedId)
        ? linkedId
        : undefined;
    if (!open) return undefined;
    if (view === "decisions") return open.id;
    if (view !== "inbox") return `conversation:${open.rootThreadId}`;
    if (open.kind === "notice") return `fyi:${open.id}`;
    return linkedInboxRowKey(open, rows);
  })();
  return { key, open, rowItemId, snoozedKey };
}
