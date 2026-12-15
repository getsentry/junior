import type { Locator, Page, Request } from "@playwright/test";

import { withRequestedMailbox } from "./harness";

export const EVENT_COUNT = 2_000;
export const PAGE_SIZE = 40;
export const MAX_MOUNTED_ROWS = 60;
export const MEMORY_CAPTURE_SEQ = 1_000;

export async function mockLongThread(
  page: Page,
  input: { lastReadSeq: number; paged: boolean; personEvery?: number },
) {
  const personEvery = input.personEvery ?? 2;
  const generatedAt = "2026-08-07T11:00:00.000Z";
  const threadId = "long-transcript";
  const conversation = {
    threadId,
    cumulativeDurationMs: 1_000,
    displayTitle: "Long transcript",
    isParticipant: true,
    kind: "thread",
    lastProgressAt: generatedAt,
    lastSeenAt: generatedAt,
    startedAt: generatedAt,
    status: "done",
    turnActive: false,
    surface: "internal",
  };
  const pageReads: Request[] = [];
  const state = {
    threadId,
    holdEarlier: Promise.resolve(),
    holdReads: Promise.resolve(),
    pageRequests: [] as string[],
    pageReadsLanded: () =>
      Promise.all(pageReads.map((request) => request.response())),
    readDelayMs: 0,
    pageRanges: [] as [number, number][],
  };
  const lastSeq = EVENT_COUNT - 1;
  const events = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, index) => {
      const seq = from + index;
      return {
        createdAt: new Date(
          Date.parse(generatedAt) + seq * 1_000,
        ).toISOString(),
        data:
          seq === MEMORY_CAPTURE_SEQ
            ? {
                type: "structured_event",
                namespace: "memory",
                name: "memories_captured",
                version: 1,
                turnId: "qa-turn",
                presentation: { icon: "brain", title: "2 memories captured" },
              }
            : {
                type: "message",
                messageId: `message-${seq}`,
                role: seq % personEvery === 0 ? "user" : "assistant",
                text: `Transcript message ${seq} with enough content to occupy a visible row.`,
              },
        seq,
      };
    });
  const eventPage = (from: number, to: number) => ({
    eventHistory: { status: "available" },
    events: events(from, to),
    generatedAt,
    ...(from > 0 ? { previousCursor: String(from) } : undefined),
    ...(to < lastSeq ? { nextCursor: String(to) } : undefined),
  });
  const aroundRange = (around: number, limit: number): [number, number] => [
    Math.max(0, Math.min(around, lastSeq) - Math.floor(limit / 2) + 1),
    Math.min(around + limit - Math.floor(limit / 2), lastSeq),
  ];

  await page.route("**/api/threads", async (route) => {
    if (new URL(route.request().url()).pathname !== "/api/threads") {
      await route.fallback();
      return;
    }
    await route.fulfill({
      json: {
        threads: [conversation],
        generatedAt,
        source: "conversation_index",
      },
    });
  });
  await page.route(
    `**/api/threads/${threadId}/queued-messages`,
    async (route) => {
      await route.fulfill({
        json: { threadId, generatedAt, messages: [] },
      });
    },
  );
  await page.route(
    `**/api/threads/${threadId}/read-position`,
    async (route) => {
      await route.fulfill({
        json: route.request().postDataJSON(),
      });
    },
  );
  await page.route(`**/api/threads/${threadId}/events?*`, async (route) => {
    const { search, searchParams } = new URL(route.request().url());
    state.pageRequests.push(search);
    pageReads.push(route.request());
    const after = searchParams.get("after");
    const message = /^message-(\d+)$/.exec(
      searchParams.get("message") ?? "",
    )?.[1];
    const around =
      searchParams.get("around") ?? searchParams.get("event") ?? message;
    const before = searchParams.get("before");
    if (before) await state.holdEarlier;
    await state.holdReads;
    if (state.readDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, state.readDelayMs));
    }
    const limit = Number(searchParams.get("limit") ?? PAGE_SIZE);
    const [from, to] = after
      ? [Number(after) + 1, Math.min(Number(after) + limit, lastSeq)]
      : around
        ? aroundRange(Number(around), limit)
        : [Math.max(0, Number(before) - limit), Number(before) - 1];
    state.pageRanges.push([from, to]);
    await route.fulfill({ json: eventPage(from, to) });
  });
  await page.route(`**/api/threads/${threadId}/outline`, async (route) => {
    await route.fulfill({
      json: {
        items: events(0, lastSeq).flatMap(({ createdAt, data, seq }) =>
          data.type === "message" && data.role === "user"
            ? [
                {
                  actorIdentityId: "identity-asker",
                  createdAt,
                  seq,
                  text: data.text,
                  reply: `Transcript message ${seq + 1} with enough content to occupy a visible row.`,
                },
              ]
            : [],
        ),
      },
    });
  });
  await page.route("**/api/memory/conversations/*/memories", async (route) => {
    await route.fulfill({
      json: {
        events: [
          {
            memoryIds: ["recalled-memory"],
            seq: 2,
            source: "recalled",
            turnId: "first-turn",
          },
          {
            memoryIds: ["captured-memory-1", "captured-memory-2"],
            seq: MEMORY_CAPTURE_SEQ,
            source: "captured",
            turnId: "qa-turn",
          },
        ],
        memories: [
          {
            content: "Checkout investigations start with deployments.",
            id: "recalled-memory",
            visibility: "public",
          },
          {
            content: "Use pnpm for repository commands.",
            id: "captured-memory-1",
            visibility: "private",
          },
          {
            content: "Dashboard transcript events should remain expandable.",
            id: "captured-memory-2",
            visibility: "public",
          },
        ],
      },
    });
  });
  await page.route(`**/api/threads/${threadId}*`, async (route) => {
    const firstSeq = input.paged ? EVENT_COUNT - PAGE_SIZE : 0;
    const behind = input.lastReadSeq + 1 < firstSeq;
    await route.fulfill({
      json: withRequestedMailbox(route, {
        ...conversation,
        authors: { "identity-asker": { fullName: "Andrew Asker" } },
        eventHistory: { status: "available" },
        events: events(firstSeq, lastSeq),
        generatedAt,
        readPosition: { lastReadSeq: input.lastReadSeq },
        ...(firstSeq > 0 ? { previousCursor: String(firstSeq) } : undefined),
        ...(behind ? { unreadCursor: String(input.lastReadSeq) } : undefined),
      }),
    });
  });
  return state;
}

export function mountedRows(transcript: Locator) {
  return transcript.locator("[data-transcript-seq]").count();
}

export function row(transcript: Locator, seq: number) {
  return transcript.locator(`[data-transcript-seq="${seq}"]`);
}

export function scrollbarHidden(transcript: Locator): Promise<boolean> {
  return transcript.evaluate(
    (element) => getComputedStyle(element).scrollbarWidth === "none",
  );
}

export function distanceFromBottom(transcript: Locator): Promise<number> {
  return transcript.evaluate(
    (element) =>
      element.scrollHeight - element.scrollTop - element.clientHeight,
  );
}

export async function recordRowMarks(page: Page) {
  await page.addInitScript(() => {
    const marks: number[] = [];
    Object.assign(window, { rowMarks: marks });
    new MutationObserver((changes) => {
      for (const { target } of changes) {
        const row = target as Element;
        if (row.hasAttribute("data-highlighted")) {
          marks.push(Number(row.getAttribute("data-transcript-seq")));
        }
      }
    }).observe(document, {
      attributeFilter: ["data-highlighted"],
      subtree: true,
    });
  });
  return () =>
    page.evaluate(
      () => (window as Window & { rowMarks?: number[] }).rowMarks ?? [],
    );
}
