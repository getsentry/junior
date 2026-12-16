import {
  inboxItemQuestion,
  type ThreadQuestionsReport,
  type InboxItemActionBody,
  type InboxItemPayload,
  type InboxSnoozeCreateBody,
  type InboxSnoozeSubjectBody,
  type InboxViewerSnooze,
} from "@sentry/junior/api/schema";
import type {
  ObjectFacts,
  OwnedObjectAnnotation,
} from "@sentry/junior-plugin-api";
import {
  type MockItemSeed,
  SENTAUR_THREAD_ID,
  seeds,
  teammate,
  viewer,
} from "./inbox-item-seeds";
import { readMockObjectLinks } from "./objects";
import { mockViewerSnooze } from "./snooze-resources";

type MockItemChange = Pick<
  InboxItemPayload,
  | "answer"
  | "answeredBy"
  | "closeAction"
  | "closeReason"
  | "closedAt"
  | "closedBy"
  | "status"
>;

const changes = new Map<string, MockItemChange>();
const snoozes = new Map<
  string,
  { snooze: InboxViewerSnooze; wakeAtMs: number }
>();

const openedWakes = new Set<string>();

export function resetMockInboxItems(): void {
  changes.clear();
  snoozes.clear();
  openedWakes.clear();
}

export function openMockWakes(inboxItemIds: readonly string[]): void {
  for (const id of inboxItemIds) openedWakes.add(id);
}

function snoozedItemIds(nowMs: number): Set<string> {
  return new Set(
    [...snoozes].flatMap(([itemId, { wakeAtMs }]) =>
      wakeAtMs > nowMs ? [itemId] : [],
    ),
  );
}

export function snoozeMockRow(nowMs: number, body: InboxSnoozeCreateBody) {
  const snoozed = seeds(nowMs).filter(
    (seed) =>
      (!("threadId" in body) || rootOf(seed) === body.threadId) &&
      isOpen(seed) &&
      (!body.inboxItemId || seed.id === body.inboxItemId),
  );
  const inboxItemIds = snoozed.map((seed) => seed.id);
  const wakeAtMs = body.wakeAt ? Date.parse(body.wakeAt) : Infinity;
  for (const seed of snoozed) {
    snoozes.set(seed.id, {
      snooze: mockViewerSnooze(body, seed.subject?.id, nowMs),
      wakeAtMs,
    });
  }
  openMockWakes(inboxItemIds);
  return { inboxItemIds };
}

export function wakeMockRow(
  nowMs: number,
  subject: InboxSnoozeSubjectBody,
): void {
  if (subject.inboxItemId) {
    snoozes.delete(subject.inboxItemId);
    return;
  }
  for (const seed of seeds(nowMs)) {
    if ("threadId" in subject && rootOf(seed) === subject.threadId)
      snoozes.delete(seed.id);
  }
}

function rootOf(seed: MockItemSeed): string | undefined {
  return seed.childLabel ? SENTAUR_THREAD_ID : seed.threadId;
}

function isOpen(seed: MockItemSeed): boolean {
  return (changes.get(seed.id)?.status ?? seed.status) === "open";
}

function related(seed: MockItemSeed, all: readonly MockItemSeed[]) {
  if (!isOpen(seed)) return undefined;
  const links = seed.linkedConversationIds ?? [];
  const items = all
    .filter(
      (other) =>
        other.id !== seed.id &&
        isOpen(other) &&
        ((seed.subject && other.subject?.id === seed.subject.id) ||
          (other.threadId !== undefined && links.includes(other.threadId))),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(({ id, title }) => ({ id, title }));
  return items.length > 0 || links.length > 0
    ? { threadIds: links, items }
    : undefined;
}

function pullRequestCard(
  url: string,
  title: string | undefined,
): OwnedObjectAnnotation | undefined {
  if (!title || !URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  const [owner, repo, type, number] = parsed.pathname.split("/").slice(1);
  if (parsed.hostname !== "github.com" || type !== "pull" || !number) {
    return undefined;
  }
  const key = `${owner}/${repo}#${number}`;
  return {
    displayType: "Pull request",
    key,
    kind: "object",
    label: key,
    objectType: "code_change",
    plugin: "github",
    status: "open",
    title,
    url,
  };
}

type CodeChangeFacts = Extract<ObjectFacts, { type: "code_change" }>;

function liveCard(
  card: OwnedObjectAnnotation,
  title: string | undefined,
  titleParts: CodeChangeFacts["titleParts"],
): OwnedObjectAnnotation {
  const live: OwnedObjectAnnotation = { ...card };
  if (title) live.title = title;
  if (card.objectType === "code_change") {
    const facts: CodeChangeFacts =
      card.facts?.type === "code_change"
        ? { ...card.facts }
        : { type: "code_change" };
    if (titleParts) facts.titleParts = titleParts;
    live.facts = facts;
  }
  return live;
}

function subjectOf(seed: MockItemSeed): InboxItemPayload["subject"] {
  const defaultKind =
    seed.todoId !== undefined
      ? "todo"
      : seed.automationId
        ? "automation"
        : "question";
  if (!seed.subject) {
    return {
      id: seed.todoId?.toString() ?? seed.automationId ?? seed.id,
      kind: defaultKind,
    };
  }
  const { kind = defaultKind, title, titleParts, ...rest } = seed.subject;
  const subject: InboxItemPayload["subject"] = { ...rest, kind };
  const card = subject.url
    ? (readMockObjectLinks([subject.url]).objects[0]?.object ??
      pullRequestCard(subject.url, title))
    : undefined;
  if (card) subject.object = liveCard(card, title, titleParts);
  return subject;
}

function payload(
  seed: MockItemSeed,
  all: readonly MockItemSeed[],
  nowMs: number,
): InboxItemPayload {
  const {
    automationId,
    childLabel,
    threadId,
    linkedConversationIds = [],
    plugin: _plugin,
    shared,
    subject: _subject,
    wake,
    ...rest
  } = seed;
  const root = rootOf(seed);
  const change = changes.get(seed.id);
  const item = { ...rest, ...change };
  const everyone = seed.assignedToEveryone ?? false;
  const relatedWork = related(seed, all);
  const snooze = snoozes.get(seed.id);
  const snoozedByViewer =
    item.status === "open" && snooze && snooze.wakeAtMs > nowMs
      ? snooze.snooze
      : undefined;
  return {
    ...item,
    ...(childLabel ? { addedByLabel: childLabel } : undefined),
    ...(snoozedByViewer ? { snoozedByViewer } : undefined),
    assignedToEveryone: everyone,
    assignees: everyone ? [] : shared ? [viewer, teammate] : [viewer],
    canAct: item.status === "open",
    needsViewer:
      item.status === "open" &&
      item.kind === "action" &&
      !everyone &&
      !snoozedByViewer,
    canAnswer: item.status === "open",
    canTake: false,
    threadIds:
      seed.todoId === undefined
        ? [...(threadId ? [threadId] : []), ...linkedConversationIds]
        : [],
    kind: seed.kind ?? "action",
    owner: automationId
      ? { id: automationId, kind: "automation" }
      : { id: threadId!, kind: "conversation" },
    subject: subjectOf(seed),
    ...(root ? { rootThreadId: root } : undefined),
    updatedAt: item.closedAt ?? seed.createdAt,
    visibility: "public",
    ...(relatedWork ? { related: relatedWork } : undefined),
    ...(wake && item.status === "open" && !openedWakes.has(seed.id)
      ? { wake }
      : undefined),
    ...(item.status !== "open"
      ? {
          closedAt: item.closedAt ?? seed.createdAt,
          closedBy: item.closedBy ?? viewer,
        }
      : undefined),
    ...(item.answer ? { answeredBy: item.answeredBy ?? viewer } : undefined),
  };
}

export function readMockInboxItems(
  nowMs: number,
  filters: {
    closed?: boolean | undefined;
    threadId?: string | undefined;
    forViewer?: boolean | undefined;
    q?: string | undefined;
    snoozed?: boolean | undefined;
  },
): InboxItemPayload[] {
  const q = filters.q?.toLowerCase();
  const snoozed = snoozedItemIds(nowMs);
  const all = seeds(nowMs);
  const items = all
    .filter(
      (seed) =>
        (!filters.threadId || seed.threadId === filters.threadId) &&
        (!q || seed.title.toLowerCase().includes(q)) &&
        (filters.snoozed
          ? snoozed.has(seed.id)
          : !filters.forViewer || !snoozed.has(seed.id)),
    )
    .map((seed) => payload(seed, all, nowMs));
  if (filters.closed)
    return items
      .filter((item) => item.status !== "open")
      .sort((a, b) => Date.parse(b.closedAt!) - Date.parse(a.closedAt!));
  return items.filter((item) => item.status === "open" || q !== undefined);
}

export function readMockInboxItem(
  nowMs: number,
  id: string,
): InboxItemPayload | undefined {
  const all = seeds(nowMs);
  const seed = all.find((candidate) => candidate.id === id);
  return seed ? payload(seed, all, nowMs) : undefined;
}

export function actOnMockInboxItem(
  nowMs: number,
  id: string,
  body: InboxItemActionBody,
): InboxItemPayload | undefined {
  const item = readMockInboxItem(nowMs, id);
  if (!item || item.status !== "open") return item;
  openMockWakes([id]);
  if (body.action === "take") return readMockInboxItem(nowMs, id);
  const closeAction =
    body.action === "done"
      ? item.subject.actions?.find((action) => action.id === body.id)?.label
      : undefined;
  changes.set(id, {
    closedAt: new Date(nowMs).toISOString(),
    closedBy: viewer,
    status: body.action === "dismiss" ? "dismissed" : "done",
    ...(body.action === "submit"
      ? { answer: { ...body.answer, requestId: id }, answeredBy: viewer }
      : undefined),
    ...(closeAction ? { closeAction } : undefined),
  });
  return readMockInboxItem(nowMs, id);
}

export function readMockThreadQuestions(
  nowMs: number,
  threadId: string,
  ids: readonly string[],
): ThreadQuestionsReport {
  const all = seeds(nowMs);
  return {
    threadId,
    questions: all
      .filter(
        (seed) =>
          (seed.threadId === threadId ||
            seed.linkedConversationIds?.includes(threadId)) &&
          subjectOf(seed).kind === "question" &&
          ids.includes(seed.id),
      )
      .map((seed) => payload(seed, all, nowMs))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map((item) => ({
        body: item.body,
        createdAt: item.createdAt,
        id: item.id,
        title: item.title,
        updatedAt: item.updatedAt,
        ...(item.closedAt ? { closedAt: item.closedAt } : undefined),
        ...(item.answer
          ? {
              answer: item.answer,
              answeredAt: item.closedAt ?? item.updatedAt,
              ...(item.answeredBy
                ? {
                    answeredBy: {
                      email: item.answeredBy.email,
                      userId: item.answeredBy.userId,
                      ...(item.answeredBy.displayName
                        ? { displayName: item.answeredBy.displayName }
                        : undefined),
                    },
                  }
                : undefined),
            }
          : undefined),
        ...(item.mentions ? { mentions: item.mentions } : undefined),
        ...(item.request ? { request: item.request } : undefined),
        ...(item.addedByTurnId ? { turnId: item.addedByTurnId } : undefined),
        ...(item.status === "open"
          ? {
              assignedToEveryone: item.assignedToEveryone,
              canAct: item.canAct,
              canAnswer: item.canAnswer,
            }
          : undefined),
      })),
  };
}

export function answerMockInboxItemByReply(
  nowMs: number,
  threadId: string,
  text: string,
): void {
  const item = readMockInboxItems(nowMs, { threadId }).find((candidate) =>
    inboxItemQuestion(candidate.request),
  );
  if (!item) return;
  changes.set(item.id, {
    answer: { other: text, requestId: item.id, values: {} },
    answeredBy: viewer,
    closeReason: "Replied in the conversation.",
    closedAt: new Date(nowMs).toISOString(),
    closedBy: viewer,
    status: "done",
  });
}

export function readMockWaitingThreads(nowMs: number) {
  const plugins = new Map(
    seeds(nowMs).flatMap((seed) =>
      seed.plugin ? [[seed.id, seed.plugin] as const] : [],
    ),
  );
  const open = mockItemsNeedingViewer(nowMs);
  const byConversation = new Map<string, InboxItemPayload[]>();
  for (const item of open) {
    const id = item.rootThreadId;
    if (id) byConversation.set(id, [...(byConversation.get(id) ?? []), item]);
  }
  return {
    conversations: [...byConversation].map(([threadId, items]) => ({
      threadId,
      items: [...items]
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .map(({ id, title }) => {
          const plugin = plugins.get(id);
          return { title, ...(plugin ? { plugin } : undefined) };
        }),
      waitingSince: items
        .map((item) => item.createdAt)
        .reduce((oldest, createdAt) =>
          createdAt < oldest ? createdAt : oldest,
        ),
    })),
  };
}

function mockItemsNeedingViewer(nowMs: number): InboxItemPayload[] {
  return readMockInboxItems(nowMs, { forViewer: true }).filter(
    (item) => item.kind === "action" && !item.assignedToEveryone,
  );
}

export function readMockInboxItemCounts(nowMs: number) {
  const needsViewer = mockItemsNeedingViewer(nowMs);
  return {
    automations: needsViewer.filter((item) => item.owner.kind === "automation")
      .length,
    decisions: needsViewer.filter((item) => inboxItemQuestion(item.request))
      .length,
    needsViewer: needsViewer.length,
    codeChanges: needsViewer.filter(
      (item) =>
        item.subject?.objectType === "code_change" &&
        item.subject.kind.includes(":"),
    ).length,
    snoozed: seeds(nowMs).filter(
      (seed) => isOpen(seed) && snoozedItemIds(nowMs).has(seed.id),
    ).length,
    todos: needsViewer.filter((item) => item.todoId !== undefined).length,
  };
}
