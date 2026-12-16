import type { Locator, Page, Route } from "@playwright/test";
import { NOW_MS } from "../../src/mock-reporting/fixtures";
import { attentionCount } from "./automation-fixture";
import type { InboxSnoozeTrigger } from "@sentry/junior/api/schema";
import {
  mockViewerSnooze,
  PULL_REQUEST_RESOURCE,
} from "../../src/mock-reporting/snooze-resources";
import { mockSearchRows } from "../search-fixture";
import { mockObjectLinks, mockPeopleCode } from "../mock-reports";

export const anyStatus = /^(Needs input|Failed|Working)$/;

export const viewer = {
  displayName: "Dashboard User",
  email: "dev@example.com",
  userId: "u-dev",
};

const base = {
  owner: { id: "slack:CREVIEW:1770003600.000200", kind: "conversation" },
  rootThreadId: "slack:CREVIEW:1770003600.000200",
  assignedToEveryone: false,
  assignees: [viewer],
  canAct: true,
  canAnswer: true,
  canTake: false,
  needsViewer: false,
  threadIds: [] as string[],
  createdAt: "2026-08-07T08:00:00.000Z",
  kind: "action" as const,
  status: "open" as const,
  updatedAt: "2026-08-07T08:30:00.000Z",
  visibility: "public" as const,
};

export function pullRequestSubject(input: {
  ask?: string;
  id?: string;
  kind: string;
  label?: string;
  mergeable?: boolean;
  resource?: typeof PULL_REQUEST_RESOURCE;
  title: string;
  titleParts?: {
    breaking?: boolean;
    scope?: string;
    text: string;
    type?: string;
  };
  url: string;
}) {
  const [, repository, number] =
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(input.url) ??
    [];
  const key = `${repository}#${number}`;
  return {
    id: input.id ?? input.url,
    kind: input.kind,
    ...(input.ask ? { ask: input.ask } : undefined),
    ...(input.label ? { label: input.label } : undefined),
    object: {
      displayType: "Pull request",
      facts: {
        type: "code_change" as const,
        ...(input.mergeable === undefined
          ? undefined
          : { mergeable: input.mergeable }),
        ...(input.titleParts ? { titleParts: input.titleParts } : undefined),
      },
      key,
      kind: "object" as const,
      label: key,
      objectType: "code_change" as const,
      plugin: "github",
      status: "open",
      title: input.title,
      url: input.url,
    },
    objectType: "code_change" as const,
    ...(input.resource ? { resource: input.resource } : undefined),
    url: input.url,
  };
}

export const threadId = "slack:CQA123:1770003600.000200";

export const rollout = {
  ...base,
  owner: { id: threadId, kind: "conversation" },
  rootThreadId: threadId,
  body: "Canary error rate is flat.",
  createdAt: "2026-08-07T11:54:30.000Z",
  id: "item-rollout",
  request: {
    question: "Roll out payments-v42?",
    fields: [
      {
        id: "go",
        kind: "choice",
        label: "Rollout",
        options: [{ label: "Roll out" }, { label: "Hold" }],
      },
    ],
  },
  title: "Approve the payments-v42 rollout",
  subject: { id: "item-rollout", kind: "question" as const },
};

export const todoForYou = {
  ...base,
  owner: { id: threadId, kind: "conversation" },
  rootThreadId: threadId,
  body: "Check the deploy calendar before the next release.",
  createdAt: "2026-08-07T11:56:00.000Z",
  id: "item-todo-rollback-window",
  title: "Confirm the rollback window",
  todoId: 13,
  visibility: "private" as const,
  subject: { id: "13", kind: "todo" },
};

export const license = {
  ...base,
  body: "The acme entry changed its license.",
  id: "item-license",
  request: {
    question: "Does acme still meet the definition?",
    fields: [
      {
        id: "decision",
        kind: "choice",
        label: "Decision",
        options: [{ label: "Approve" }, { label: "Reject" }],
      },
      { id: "reason", kind: "text", label: "Reason" },
    ],
  },
  title: "Review the acme license entry",
  subject: { id: "item-license", kind: "question" as const },
};

export const audit = {
  ...license,
  createdAt: "2026-08-07T09:10:00.000Z",
  id: "item-audit",
  title: "Review the globex license entry",
  subject: { id: "item-audit", kind: "question" as const },
};

export const prReady = {
  ...base,
  body: "Junior opened a pull request for the payments retry fix.",
  id: "item-pr-ready",
  kind: "notice" as const,
  subject: pullRequestSubject({
    id: "acme/payments#42",
    kind: "question",
    title: "fix(payments): Retry declined webhooks",
    url: "https://github.com/acme/payments/pull/42",
  }),
  title: "Pull request ready for review",
};

export const answered = {
  ...license,
  answer: {
    requestId: "request-initech",
    values: { decision: ["Approve"], reason: ["MIT license, no change."] },
  },
  body: "The initech entry changed its license.",
  answeredBy: viewer,
  closedAt: "2026-08-07T09:40:00.000Z",
  createdAt: "2026-08-07T09:30:00.000Z",
  closedBy: viewer,
  id: "item-initech",
  status: "done" as const,
  title: "Review the initech license entry",
  subject: { id: "item-initech", kind: "question" as const },
};

const dismissedNotice = {
  ...base,
  body: "The nightly digest skipped two noisy alerts.",
  closeReason: "Muted both alerts.",
  closedAt: "2026-08-07T09:50:00.000Z",
  closedBy: viewer,
  id: "item-digest",
  kind: "notice" as const,
  status: "dismissed" as const,
  title: "Digest skipped two alerts",
  subject: { id: "item-digest", kind: "question" as const },
};

export const migration = {
  ...license,
  owner: { id: threadId, kind: "conversation" },
  rootThreadId: threadId,
  body: "The billing migration is ready.",
  threadIds: [threadId],
  createdAt: "2026-08-07T10:20:00.000Z",
  id: "item-migration",
  title: "Pick the billing migration window",
  subject: { id: "item-migration", kind: "question" as const },
};

export const pullRequestResource = PULL_REQUEST_RESOURCE;

export const prMerge = {
  ...base,
  owner: { id: threadId, kind: "conversation" },
  rootThreadId: threadId,
  body: "**Retry checkout writes after lock timeouts** is approved, and GitHub says that it can merge.",
  threadIds: [threadId],
  createdAt: "2026-08-07T11:00:00.000Z",
  id: "item-pr-merge",
  kind: "action" as const,
  subject: pullRequestSubject({
    kind: "github:pull_request",
    ask: "Ready to merge",
    label: "Pull request",
    resource: pullRequestResource,
    title: "Retry checkout writes after lock timeouts",
    url: "https://github.com/getsentry/payments/pull/42",
  }),
  title: "Ready to merge · #42",
};

export const prReview = {
  ...prMerge,
  owner: { id: "slack:CREVIEW:1770003600.000200", kind: "conversation" },
  rootThreadId: "slack:CREVIEW:1770003600.000200",
  body: "GitHub asks you to review **Pin the release train**.",
  threadIds: [],
  createdAt: "2026-08-07T09:00:00.000Z",
  id: "item-pr-review",
  subject: pullRequestSubject({
    kind: "github:pull_request",
    ask: "Review requested",
    label: "Pull request",
    resource: pullRequestResource,
    title: "Pin the release train",
    url: "https://github.com/getsentry/payments/pull/91",
  }),
  title: "Review requested · #91",
};

const releaseThreadId = "slack:CQA456:1770021600.000600";
const pinPullRequest = pullRequestSubject({
  kind: "github:pull_request",
  ask: "Review requested",
  label: "Pull request",
  mergeable: false,
  title: "Pin the release train to payments 4.2 (#91)",
  url: "https://github.com/getsentry/payments/pull/91",
});

export const pinReview = {
  ...base,
  owner: { id: releaseThreadId, kind: "conversation" },
  rootThreadId: releaseThreadId,
  body: "GitHub asks you to review #91.\n\nhttps://github.com/getsentry/payments/pull/91",
  threadIds: [releaseThreadId],
  createdAt: "2026-08-07T09:20:00.000Z",
  id: "item-pin-review",
  subject: pinPullRequest,
  title: "Review requested · #91",
};

export const pinChecks = {
  ...pinReview,
  body: "The required checks failed on **Pin the release train to payments 4.2**: https://github.com/getsentry/payments/pull/91",
  createdAt: "2026-08-07T09:40:00.000Z",
  id: "item-pin-checks",
  kind: "notice" as const,
  title: "Checks failed · #91",
};

export const releaseNotes = {
  ...base,
  owner: { id: releaseThreadId, kind: "conversation" },
  rootThreadId: releaseThreadId,
  body: "Release notes for 0.288.0 are drafted in the release PR.",
  threadIds: [releaseThreadId],
  createdAt: "2026-08-07T09:30:00.000Z",
  id: "item-release-notes",
  kind: "notice" as const,
  title: "Release notes drafted",
  subject: { id: "item-release-notes", kind: "question" as const },
};

export const digest = {
  ...base,
  owner: { id: "scheduler:daily-ops-digest", kind: "conversation" },
  rootThreadId: "scheduler:daily-ops-digest",
  assignedToEveryone: true,
  assignees: [],
  body: "The digest skipped two noisy alerts.",
  createdAt: "2026-08-07T07:00:00.000Z",
  id: "item-digest-open",
  kind: "notice" as const,
  title: "Digest skipped two noisy alerts",
  subject: { id: "item-digest-open", kind: "question" as const },
};

export const grab = {
  ...base,
  owner: { id: "slack:CGRAB:1770003600.000300", kind: "conversation" },
  rootThreadId: "slack:CGRAB:1770003600.000300",
  assignedToEveryone: true,
  assignees: [],
  body: "The usual on-call is out on Friday.",
  canTake: true,
  createdAt: "2026-08-07T10:00:00.000Z",
  id: "item-grab",
  request: {
    question: "Who covers the Friday deploy?",
    fields: [
      {
        id: "cover",
        kind: "choice",
        label: "Cover",
        options: [{ label: "I can" }, { label: "Not this week" }],
      },
    ],
  },
  title: "Cover the Friday deploy",
  subject: { id: "item-grab", kind: "question" as const },
};

export function automationAlert(automationId: string, title: string) {
  return {
    ...base,
    body: "Blocked: GitHub access expired. Fix the problem, then resume it.",
    createdAt: "2026-08-07T11:00:00.000Z",
    id: `alert-${automationId}`,
    owner: { id: automationId, kind: "automation" },
    rootThreadId: undefined,
    subject: { id: automationId, kind: "automation" },
    title,
  };
}

export function failedRunAlert(automationId: string, title: string) {
  return {
    ...automationAlert(automationId, title),
    body: "Last run failed.",
    id: `alert-run-${automationId}`,
    request: {
      question: "Last run failed.",
      fields: [
        {
          id: "step",
          kind: "choice",
          label: "Next step",
          options: [{ label: "Run again" }, { label: "Pause" }],
        },
      ],
    },
  };
}

type AskItem = {
  answer?: unknown;
  assignedToEveryone?: boolean;
  answeredBy?: { displayName?: string; email: string; userId: string };
  body: string;
  closedAt?: string;
  createdAt: string;
  id: string;
  owner: { id: string };
  request?: unknown;
  status?: string;
  subject?: { id?: string; kind?: string };
  title: string;
  updatedAt: string;
};

export function threadQuestions(route: Route, items: readonly AskItem[]) {
  const url = new URL(route.request().url());
  const threadId = decodeURIComponent(url.pathname.split("/").at(-2)!);
  const ids = url.searchParams.get("ids")?.split(",") ?? [];
  return {
    threadId,
    questions: items
      .filter(
        (item) =>
          item.subject?.kind === "question" &&
          item.owner.id === threadId &&
          ids.includes(item.subject.id ?? item.id),
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map((item) => ({
        body: item.body,
        createdAt: item.createdAt,
        id: item.subject?.id ?? item.id,
        title: item.title,
        updatedAt: item.updatedAt,
        ...(item.status && item.status !== "open"
          ? { closedAt: item.closedAt ?? item.updatedAt }
          : undefined),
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
        ...(item.request ? { request: item.request } : undefined),
        ...(!item.status || item.status === "open"
          ? {
              assignedToEveryone: item.assignedToEveryone ?? false,
              canAct: true,
              canAnswer: true,
            }
          : undefined),
      })),
  };
}

type MockItem = Omit<typeof license, "status"> & {
  status: string;
  subject?: { objectType?: string };
};

export async function mockInboxItems(
  page: Page,
  options: {
    automations?: () => number;
    failActions?: string[];
    keepOpen?: boolean;
    now?: () => number | Promise<number>;
    open?: unknown[];
    pageSize?: number;
    snoozes?: ({
      triggers?: InboxSnoozeTrigger[];
      untilClosed?: true;
      untilMs?: number;
      untilSetTime?: true;
    } & (
      | { conversationId: string; inboxItemId?: string }
      | { inboxItemId: string }
    ))[];
  } = {},
) {
  const actions: { body: unknown; id: string }[] = [];
  let open = (options.open ?? [
    rollout,
    license,
    audit,
    prReady,
    migration,
  ]) as MockItem[];
  const inRow = (
    threadId: string,
    item: {
      threadIds: readonly string[];
      owner: { id: string };
      rootThreadId?: string;
    },
  ) =>
    item.rootThreadId === threadId ||
    item.owner.id === threadId ||
    item.threadIds.includes(threadId);
  const itemsOf = (subject: {
    conversationId?: string;
    inboxItemId?: string;
  }) =>
    open
      .filter((i) =>
        subject.inboxItemId
          ? i.id === subject.inboxItemId
          : inRow(subject.conversationId!, i),
      )
      .map((i) => i.id);
  const snoozes = new Map<
    string,
    { snooze: ReturnType<typeof mockViewerSnooze>; untilMs: number }
  >();
  const snooze = (
    subject: { conversationId?: string; inboxItemId?: string },
    body: Parameters<typeof mockViewerSnooze>[0],
    nowMs: number,
  ) => {
    const inboxItemIds = itemsOf(subject);
    for (const id of inboxItemIds) {
      const item = open.find((i) => i.id === id) as
        | { subject?: { url?: string } }
        | undefined;
      snoozes.set(id, {
        snooze: mockViewerSnooze(body, item?.subject?.url, nowMs),
        untilMs: body.wakeAt ? Date.parse(body.wakeAt) : Infinity,
      });
    }
    return inboxItemIds;
  };
  for (const {
    triggers,
    untilClosed,
    untilMs,
    untilSetTime,
    ...subject
  } of options.snoozes ?? []) {
    const ids = snooze(
      subject,
      {
        triggers,
        untilClosed,
        wakeAt: untilMs ? new Date(untilMs).toISOString() : undefined,
      },
      NOW_MS,
    );
    for (const id of untilSetTime ? ids : []) {
      const { snooze: made, untilMs: at } = snoozes.get(id)!;
      const { wakeAt: _wakeAt, ...rest } = made;
      snoozes.set(id, { snooze: { ...rest, untilSetTime }, untilMs: at });
    }
  }
  let snoozeChanges = 0;
  const snoozedRows = async () => {
    const nowMs = await (options.now ?? (() => NOW_MS))();
    return new Set(
      [...snoozes].flatMap(([id, { untilMs }]) =>
        untilMs > nowMs ? [id] : [],
      ),
    );
  };
  const asleep = (sleeping: Set<string>, item: { id: string }) =>
    sleeping.has(item.id);
  await page.route("**/api/inbox/snoozes", async (route) => {
    const request = route.request();
    const body = request.postDataJSON();
    if (request.method() === "POST") {
      const inboxItemIds = snooze(
        body,
        body,
        await (options.now ?? (() => NOW_MS))(),
      );
      snoozeChanges++;
      return route.fulfill({ json: { inboxItemIds }, status: 201 });
    }
    if (request.method() === "DELETE") {
      for (const id of itemsOf(body)) snoozes.delete(id);
      snoozeChanges++;
      return route.fulfill({ status: 204 });
    }
    return route.fallback();
  });
  await page.route("**/api/versions**", async (route) => {
    const sleeping = [...(await snoozedRows())].sort().join(",");
    return route.fulfill({
      json: {
        threadDetails: {},
        threads: "mock",
        inboxItems: `mock:${snoozeChanges}:${sleeping}`,
        spend: "mock",
      },
    });
  });
  const archived = [answered, dismissedNotice];
  const closedNow: MockItem[] = [];
  await mockSearchRows(page, {
    inboxItems: () =>
      [...open, ...closedNow, ...archived].map((i) => ({
        body: i.body,
        id: i.id,
        status:
          i.status === "open"
            ? "open"
            : i.status === "dismissed"
              ? "dismissed"
              : "done",
        title: i.title,
      })),
  });
  await page.route("**/api/threads/*/questions?*", (route) =>
    route.fulfill({
      json: threadQuestions(route, [...open, ...closedNow, ...archived]),
    }),
  );
  await page.route("**/api/inbox-items**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api\/inbox-items/, "");
    if (path === "/count") {
      const sleeping = await snoozedRows();
      const needsViewer = open.filter(
        (i) =>
          i.kind === "action" &&
          i.canAct &&
          !i.assignedToEveryone &&
          !asleep(sleeping, i),
      );
      return route.fulfill({
        json: {
          automations: (options.automations ?? attentionCount)(),
          decisions: needsViewer.filter((i) => "request" in i && i.request)
            .length,
          needsViewer: needsViewer.length,
          codeChanges: needsViewer.filter(
            (i) =>
              i.subject?.objectType === "code_change" &&
              i.subject.kind !== "question",
          ).length,
          snoozed: new Set(
            open.filter((i) => asleep(sleeping, i)).map((i) => i.owner.id),
          ).size,
          todos: needsViewer.filter((i) => "todoId" in i).length,
        },
      });
    }
    if (path === "" || path === "/") {
      const linked = url.searchParams.get("threadId");
      const owner = url.searchParams.get("owner");
      const q = url.searchParams.get("q")?.toLowerCase() ?? "";
      const closed = (url.searchParams.get("status") ?? "open") !== "open";
      const sleeping = await snoozedRows();
      const forViewer = url.searchParams.get("for") === "viewer";
      const snoozedOnly = url.searchParams.get("snoozed") === "true";
      const list = (
        closed
          ? [...archived].sort((x, y) => y.closedAt.localeCompare(x.closedAt))
          : q
            ? [...open, ...archived]
            : open
      ).filter(
        (i) =>
          (!linked || i.threadIds.includes(linked)) &&
          (!owner || i.owner.kind === owner) &&
          `${i.title}\n${i.body}`.toLowerCase().includes(q) &&
          (snoozedOnly
            ? asleep(sleeping, i)
            : !forViewer || Boolean(q || linked) || !asleep(sleeping, i)),
      );
      if (!closed && url.searchParams.get("sort") === "waiting") {
        const waits = (i: (typeof list)[number]) =>
          Number(i.kind === "action" && i.canAct && !i.assignedToEveryone);
        list.sort(
          (x, y) =>
            waits(y) - waits(x) ||
            y.createdAt.localeCompare(x.createdAt) ||
            y.id.localeCompare(x.id),
        );
      }
      const start = Number(url.searchParams.get("cursor") ?? 0);
      const end = start + (options.pageSize ?? list.length);
      const withSnooze = (i: (typeof list)[number]) =>
        asleep(sleeping, i)
          ? { ...i, snoozedByViewer: snoozes.get(i.id)!.snooze }
          : i;
      return route.fulfill({
        json: {
          items: list.slice(start, end).map(withSnooze),
          ...(end < list.length ? { nextCursor: String(end) } : undefined),
        },
      });
    }
    const action = path.match(/^\/([^/]+)\/actions$/);
    if (action) {
      const id = decodeURIComponent(action[1]!);
      const item = open.find((i) => i.id === id);
      if (options.failActions?.includes(id))
        return route.fulfill({ json: { error: "Failed" }, status: 500 });
      const body = route.request().postDataJSON();
      actions.push({ body, id });
      if (item && body?.action === "take") {
        const taken = {
          ...item,
          assignedToEveryone: false,
          assignees: [viewer],
          canTake: false,
        };
        open = open.map((i) => (i.id === id ? taken : i));
        return route.fulfill({ json: taken });
      }
      if (options.keepOpen) return route.fulfill({ json: item });
      open = open.filter((i) => i.id !== id);
      if (item)
        closedNow.push({
          ...item,
          ...(body?.action === "submit"
            ? { answer: body.answer, answeredBy: viewer }
            : undefined),
          status: "done",
        });
      return route.fulfill({ json: { ...item, status: "done" } });
    }
    const item = [...open, ...closedNow, ...archived].find(
      (i) => i.id === decodeURIComponent(path.slice(1)),
    );
    return item
      ? route.fulfill({ json: item })
      : route.fulfill({ json: { error: "Not found" }, status: 404 });
  });
  return actions;
}

export async function mockViewerCodeChanges(
  page: Page,
  changes: readonly {
    draft?: boolean;
    idleDays: number;
    number: number;
    size?: { additions?: number; changedFiles?: number; deletions?: number };
    stack?: {
      id: string;
      kind: "automation" | "conversation";
      title?: string;
    };
    state?: "closed" | "merged" | "open";
    title: string;
  }[],
) {
  await page.route(/\/api\/people\/[^/]+\/code(\?.*)?$/, async (route) => {
    const report = await mockPeopleCode(route);
    const nowMs = Date.parse(report.generatedAt);
    const daysAgo = (days: number) =>
      new Date(nowMs - days * 86_400_000).toISOString();
    const offset = Number(
      new URL(route.request().url()).searchParams.get("cursor") ?? 0,
    );
    await route.fulfill({
      json: {
        ...report,
        nextCursor:
          offset + 100 < changes.length ? String(offset + 100) : undefined,
        changes: changes.slice(offset, offset + 100).map((change) => ({
          id: `00000000-0000-4000-9000-${String(change.number).padStart(12, "0")}`,
          lastActivityAt: daysAgo(change.idleDays),
          number: change.number,
          openedAt: daysAgo(30),
          provider: "github",
          repository: "getsentry/payments",
          ...(change.stack ? { stack: change.stack } : undefined),
          state: change.state ?? "open",
          title: change.title,
          url: `https://github.com/getsentry/payments/pull/${change.number}`,
        })),
      },
    });
  });
  const cards = new Map(
    changes.map((change) => {
      const label = `getsentry/payments#${change.number}`;
      const status = change.draft ? "draft" : (change.state ?? "open");
      return [
        `https://github.com/getsentry/payments/pull/${change.number}`,
        {
          displayType: "Pull request",
          facts: { type: "code_change", ...change.size },
          key: label,
          kind: "object",
          label,
          objectType: "code_change",
          plugin: "github",
          status,
          title: change.title,
        },
      ];
    }),
  );
  await page.route(/\/api\/objects\?/, async (route) => {
    const urls = new URL(route.request().url()).searchParams.getAll("url");
    if (!urls.some((url) => cards.has(url))) return route.fallback();
    const report: { objects: { object?: unknown; url: string }[] } =
      await mockObjectLinks(route);
    await route.fulfill({
      json: {
        ...report,
        objects: urls.flatMap((url) => {
          const card = cards.get(url);
          if (card) return [{ object: { ...card, url }, url }];
          return report.objects.filter((entry) => entry.url === url);
        }),
      },
    });
  });
}

export function rowHead(scope: Page | Locator, title: string) {
  return scope
    .locator("[data-inbox-row]")
    .filter({ hasText: title })
    .getByRole("link", { name: title })
    .first();
}

export async function openRow(head: Locator) {
  const row = head.locator("xpath=ancestor::*[@data-inbox-row][1]");
  const open = row
    .getByRole("link", { name: "Open thread" })
    .or(
      head
        .page()
        .getByRole("dialog")
        .getByRole("link", { name: "Open thread" }),
    )
    .first();
  await head.hover();
  if (!(await open.isVisible())) {
    const expand = row.locator('[aria-controls^="inbox-row-"]').first();
    if ((await expand.count()) === 0) return head.click();
    await expand.click();
  }
  await open.click();
}

export const openRowOf = (page: Page) =>
  page.locator("li[data-inbox-row][data-expanded]");

export async function expandRow(head: Locator) {
  const row = head.locator("xpath=ancestor::*[@data-inbox-row][1]");
  await row.locator('[aria-controls^="inbox-row-"]').first().click();
}
