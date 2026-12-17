import type { Page, Request } from "@playwright/test";

import { withRequestedMailbox } from "./harness";

const PAGE_SIZE = 40;

export function recordPageRequests(page: Page) {
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/events")) requests.push(url.search);
  });
  return requests;
}

export async function mockReadPositionThread(
  page: Page,
  input: { eventCount: number; lastReadSeq: number },
) {
  const generatedAt = "2026-08-07T11:00:00.000Z";
  const threadId = "read-position";
  const conversation = {
    threadId,
    cumulativeDurationMs: 1_000,
    displayTitle: "Read position",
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
    eventCount: input.eventCount,
    detailGate: Promise.resolve(),
    newerGate: Promise.resolve(),
    newerGateAfter: 0,
    failNewer: false,
    turnStartSeq: -1,
    memoryCaptureSeq: -1,
    turnEndSeqs: [] as number[],
    taskSeqs: [] as number[],
    tallSeqs: [] as number[],
    pagedDetail: false,
    servesUnreadPage: false,
    detailRequests: [] as string[],
    pageReadsLanded: () =>
      Promise.all(pageReads.map((request) => request.response())),
    reported: [] as number[],
  };
  let stored = input.lastReadSeq;

  await page.route(
    (url) => url.pathname === "/api/threads",
    async (route) => {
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
    },
  );
  await page.route(`**/api/threads/${threadId}/messages`, async (route) => {
    await route.fulfill({
      json: { threadId, messageId: "sent", status: "accepted" },
    });
  });
  await page.route(
    `**/api/threads/${threadId}/read-position`,
    async (route) => {
      const { lastReadSeq } = route.request().postDataJSON() as {
        lastReadSeq: number;
      };
      state.reported.push(lastReadSeq);
      stored = Math.max(stored, lastReadSeq);
      await route.fulfill({
        json: { lastReadSeq: stored },
      });
    },
  );
  const events = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, index) => {
      const seq = from + index;
      return {
        createdAt: new Date(
          Date.parse(generatedAt) + seq * 1_000,
        ).toISOString(),
        data:
          seq === state.turnStartSeq
            ? {
                type: "turn_lifecycle",
                state: "started",
                turnId: `turn-${seq}`,
              }
            : seq === state.memoryCaptureSeq
              ? {
                  type: "structured_event",
                  namespace: "memory",
                  name: "memories_captured",
                  version: 1,
                  turnId: "qa-turn",
                  presentation: { icon: "brain", title: "2 memories captured" },
                }
              : state.taskSeqs.includes(seq)
                ? {
                    type: "subagent",
                    startedSeq: seq,
                    startedAt: generatedAt,
                    childThreadId: `task-${seq}`,
                    childKind: "task",
                    subagentKind: "agent",
                    agentName: "planner",
                    title: `Task ${seq}`,
                    status: "completed",
                  }
                : state.turnEndSeqs.includes(seq)
                  ? {
                      type: "turn_lifecycle",
                      state: "succeeded",
                      turnId: `turn-${seq}`,
                    }
                  : {
                      type: "message",
                      messageId: `message-${seq}`,
                      role: seq % 2 === 0 ? "user" : "assistant",
                      text: state.tallSeqs.includes(seq)
                        ? [
                            `Transcript message ${seq} starts here.`,
                            ...Array.from(
                              { length: 30 },
                              (_, line) => `Line ${line} of a long reply.`,
                            ),
                          ].join("\n\n")
                        : `Transcript message ${seq} with enough content to occupy a visible row.`,
                    },
        seq,
      };
    });
  await page.route(`**/api/threads/${threadId}/events?*`, async (route) => {
    pageReads.push(route.request());
    const query = new URL(route.request().url()).searchParams;
    const after = query.get("after");
    const turn = query.get("turn");
    if (turn && turn !== `turn-${state.turnStartSeq}`) {
      await route.fulfill({
        status: 404,
        json: { error: "Turn not found." },
      });
      return;
    }
    const around =
      query.get("around") ??
      query.get("event") ??
      query.get("message")?.replace(/^message-/, "") ??
      (turn ? String(state.turnStartSeq) : null);
    const newer = after ?? around;
    if (newer && Number(newer) >= state.newerGateAfter) {
      await state.newerGate;
      if (state.failNewer) {
        await route.fulfill({ status: 500, json: { error: "failed" } });
        return;
      }
    }
    const latestSeq = state.eventCount - 1;
    const [from, to] = after
      ? [Number(after) + 1, Math.min(Number(after) + PAGE_SIZE, latestSeq)]
      : around
        ? aroundRange(Number(around))
        : [
            Math.max(0, Number(query.get("before")) - PAGE_SIZE),
            Number(query.get("before")) - 1,
          ];
    await route.fulfill({ json: eventPage(from, to) });
  });
  const aroundRange = (around: number): [number, number] => [
    Math.max(0, around - PAGE_SIZE / 2 + 1),
    Math.min(around + PAGE_SIZE / 2, state.eventCount - 1),
  ];
  const eventPage = (from: number, to: number) => ({
    eventHistory: { status: "available" },
    events: events(from, to),
    generatedAt,
    ...(from > 0 ? { previousCursor: String(from) } : undefined),
    ...(to < state.eventCount - 1 ? { nextCursor: String(to) } : undefined),
  });
  await page.route(`**/api/threads/${threadId}*`, async (route) => {
    const { search, searchParams } = new URL(route.request().url());
    state.detailRequests.push(search);
    await state.detailGate;
    const firstSeq = state.pagedDetail
      ? Math.max(0, state.eventCount - PAGE_SIZE)
      : 0;
    const behind = stored + 1 < firstSeq;
    await route.fulfill({
      json: withRequestedMailbox(route, {
        ...conversation,
        eventHistory: { status: "available" },
        events: events(firstSeq, state.eventCount - 1),
        generatedAt,
        readPosition: { lastReadSeq: stored },
        ...(firstSeq > 0 ? { previousCursor: String(firstSeq) } : undefined),
        ...(behind ? { unreadCursor: String(stored) } : undefined),
        ...(behind &&
        state.servesUnreadPage &&
        searchParams.get("unreadPage") === "true"
          ? { unreadPage: eventPage(...aroundRange(stored)) }
          : undefined),
      }),
    });
  });
  return state;
}
