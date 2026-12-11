import type { AppContext } from "@/app/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  actorDirectoryReportSchema,
  codeOverviewReportSchema,
  THREAD_DETAIL_VERSION_HEADER,
  threadChildAgentsReportSchema,
  threadDetailReportSchema,
  threadUnchangedDetailWithMailboxSchema,
  threadEventPageSchema,
  threadFeedSchema,
  type ThreadDetailReport,
  type ThreadSummaryReport,
} from "@sentry/junior/api/schema";

import { createDashboardApp, resetMockDashboardState } from "../src/app";
import {
  ARCHIVED_THREAD_ID,
  threadTimeBounds,
  DASHBOARD_QA_ARCHIVED_THREAD_ID,
  DASHBOARD_QA_ROOT_THREAD_ID,
  DASHBOARD_QA_THREAD_ID,
  NOW,
  resetMockThreadViewerState,
} from "../src/mock-reporting/fixtures";
import { createTestAppContext } from "../../junior/tests/fixtures/app-context";

let appContext: AppContext;
beforeEach(() => {
  appContext = createTestAppContext();
});

const DASHBOARD_QA_CHILD_IDS = [
  "junior:internal:dashboard-qa:advisor-plan",
  "junior:internal:dashboard-qa:advisor-review",
];

describe("dashboard canonical-event mock routes", () => {
  afterEach(() => {
    // Keep the default archived fixture available for later visual/mock runs.
    resetMockThreadViewerState();
  });

  it("derives public location bounds independently of summary order", () => {
    const summary = (
      threadId: string,
      startedAt: string,
      lastSeenAt: string,
    ): ThreadSummaryReport => ({
      kind: "thread",
      channel: "CQA123",
      channelName: "proj-checkout",
      threadId,
      cumulativeDurationMs: 1_000,
      displayTitle: threadId,
      isParticipant: false,
      lastProgressAt: lastSeenAt,
      lastSeenAt,
      startedAt,
      status: "done",
      turnActive: false,
      surface: "slack",
    });
    const summaries = [
      summary("middle", "2026-01-02T00:00:00.000Z", "2026-01-10T00:00:00.000Z"),
      summary(
        "earliest",
        "2026-01-01T00:00:00.000Z",
        "2026-01-05T00:00:00.000Z",
      ),
      summary("latest", "2026-01-03T00:00:00.000Z", "2026-01-20T00:00:00.000Z"),
    ];

    const ordered = threadTimeBounds([summaries[0]!, ...summaries.slice(1)]);
    const reversedSummaries = [...summaries].reverse();
    const reversed = threadTimeBounds([
      reversedSummaries[0]!,
      ...reversedSummaries.slice(1),
    ]);
    expect(reversed).toEqual(ordered);
    expect(ordered.firstSeenAt).toBe("2026-01-01T00:00:00.000Z");
    expect(ordered.lastSeenAt).toBe("2026-01-20T00:00:00.000Z");
  });

  it("serves canonical detail, directory, and aggregate reports", async () => {
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      authRequired: false,
      allowedDomains: [],
      mockConversations: true,
    });

    const me = await app.fetch(new Request("http://localhost/api/me"));
    await expect(me.json()).resolves.toEqual({
      autoArchiveDefault: false,
      autoArchiveGraceHours: 24,
      user: { email: "dev@example.com", emailVerified: true, isAdmin: false },
    });

    const code = await app.fetch(new Request("http://localhost/api/code"));
    expect(code.status).toBe(200);
    const codeOverview = codeOverviewReportSchema.parse(await code.json());
    expect(codeOverview.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ repository: "getsentry/junior" }),
      ]),
    );

    const conversations = await app.fetch(
      new Request("http://localhost/api/threads"),
    );
    expect(conversations.status).toBe(200);
    const body = (await conversations.json()) as {
      threads: Array<{
        actorIdentity?: { email?: string };
        channel?: string;
        threadId: string;
        cumulativeDurationMs: number;
        locationId?: string;
      }>;
      nextCursor?: string;
      source: string;
    };
    expect(body.source).toBe("conversation_index");
    // The mock pages the feed like the API, so read the next page too.
    expect(body.nextCursor).toBeDefined();
    const nextPage = await app.fetch(
      new Request(
        `http://localhost/api/threads?cursor=${encodeURIComponent(body.nextCursor!)}`,
      ),
    );
    const nextBody = (await nextPage.json()) as typeof body;
    expect(nextBody.nextCursor).toBeUndefined();
    const allConversations = [...body.threads, ...nextBody.threads];
    expect(body.threads[0]?.threadId).toBe(
      "slack:CQA123:1770003600.000200",
    );
    expect(body.threads.map((item) => item.threadId)).toContain(
      DASHBOARD_QA_ROOT_THREAD_ID,
    );
    expect(body.threads.map((item) => item.threadId)).not.toContain(
      ARCHIVED_THREAD_ID,
    );
    expect(body.threads.map((item) => item.threadId)).not.toEqual(
      expect.arrayContaining(DASHBOARD_QA_CHILD_IDS),
    );

    const archived = await app.fetch(
      new Request("http://localhost/api/threads?status=archived"),
    );
    expect(archived.status).toBe(200);
    const archivedBody = (await archived.json()) as typeof body;
    expect(archivedBody.threads.map((item) => item.threadId)).toEqual([
      ARCHIVED_THREAD_ID,
    ]);

    const restore = await app.fetch(
      new Request("http://localhost/api/threads/archive", {
        body: JSON.stringify({
          archived: false,
          threads: [{ threadId: ARCHIVED_THREAD_ID, lastSeenAt: NOW }],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      }),
    );
    expect(restore.status).toBe(200);
    await expect(restore.json()).resolves.toEqual({
      threads: [{ archivedAt: null, threadId: ARCHIVED_THREAD_ID }],
    });

    const restoredFeed = await app.fetch(
      new Request("http://localhost/api/threads"),
    );
    const restoredBody = (await restoredFeed.json()) as typeof body;
    expect(restoredBody.threads.map((item) => item.threadId)).toContain(
      ARCHIVED_THREAD_ID,
    );
    resetMockThreadViewerState();
    expect(
      body.threads
        .filter((item) => item.channel?.startsWith("C"))
        .every((item) => item.locationId === `mock:${item.channel}`),
    ).toBe(true);
    expect(body.threads[0]).not.toHaveProperty("events");

    const personal = await app.fetch(
      new Request("http://localhost/api/threads?actorEmail=dev%40example.com"),
    );
    const personalBody = (await personal.json()) as typeof body;
    expect(
      personalBody.threads.every(
        (item) => item.actorIdentity?.email === "dev@example.com",
      ),
    ).toBe(true);

    const stats = await app.fetch(
      new Request("http://localhost/api/threads/stats"),
    );
    const statsBody = (await stats.json()) as {
      metricDays: Array<{
        threads: number;
        costUsd?: number;
        durationMs: number;
      }>;
      windowEnd: string;
      windowStart: string;
    };
    const statsDays = statsBody.metricDays;
    expect(statsDays.reduce((sum, day) => sum + day.threads, 0)).toBe(
      allConversations.length,
    );
    expect(statsDays.reduce((sum, day) => sum + day.durationMs, 0)).toBe(
      allConversations.reduce(
        (sum, conversation) => sum + conversation.cumulativeDurationMs,
        0,
      ),
    );
    expect(
      statsDays.reduce((sum, day) => sum + (day.costUsd ?? 0), 0),
    ).toBeGreaterThan(0);
    expect(statsBody.windowEnd).toBe(NOW);
    expect(statsBody.windowStart).toBe("2026-05-10T00:00:00.000Z");

    const people = await app.fetch(new Request("http://localhost/api/people"));
    const peopleBody = actorDirectoryReportSchema.parse(await people.json());
    expect(peopleBody.people.length).toBeGreaterThan(0);
    expect(peopleBody.activityDays).toHaveLength(90);
    const profileResponse = await app.fetch(
      new Request(
        `http://localhost/api/people/${encodeURIComponent(
          peopleBody.people[0]!.actor.email,
        )}`,
      ),
    );
    const profile = (await profileResponse.json()) as {
      activityDays: unknown[];
      locations: unknown[];
      surfaces: unknown[];
    };
    expect(profile.activityDays).toHaveLength(365);
    expect(profile.locations.length).toBeGreaterThan(0);
    expect(profile.surfaces.length).toBeGreaterThan(0);

    const locations = await app.fetch(
      new Request("http://localhost/api/locations"),
    );
    const locationBody = (await locations.json()) as {
      locations: Array<{
        threads: number;
        id: string;
        label: string;
      }>;
      privateActivity: { threads: number };
    };
    expect(locationBody.locations.map((item) => item.label)).toContain(
      "#proj-checkout",
    );
    expect(locationBody.privateActivity.threads).toBeGreaterThan(0);
    expect(
      locationBody.locations.reduce(
        (sum, item) => sum + item.threads,
        locationBody.privateActivity.threads,
      ),
    ).toBe(allConversations.length);
    const locationResponse = await app.fetch(
      new Request(
        `http://localhost/api/locations/${encodeURIComponent(
          locationBody.locations[0]!.id,
        )}`,
      ),
    );
    const location = (await locationResponse.json()) as {
      activityDays: unknown[];
      actors: unknown[];
      recentThreads: Array<{ locationId?: string }>;
    };
    expect(location.activityDays).toHaveLength(90);
    expect(location.actors.length).toBeGreaterThan(0);
    expect(
      location.recentThreads.every(
        (conversation) =>
          conversation.locationId === locationBody.locations[0]!.id,
      ),
    ).toBe(true);
  });

  it("serves direct canonical event fixtures for every dashboard state", async () => {
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      authRequired: false,
      allowedDomains: [],
      mockConversations: true,
    });

    const readDetail = async (threadId: string) => {
      const response = await app.fetch(
        new Request(
          `http://localhost/api/threads/${encodeURIComponent(threadId)}`,
        ),
      );
      expect(response.status).toBe(200);
      return threadDetailReportSchema.parse(await response.json());
    };

    const active = await readDetail("slack:CQA123:1770003600.000200");
    expect(
      active.events.flatMap((event) =>
        event.data.type === "tool_calls"
          ? event.data.calls.map((call) => call.name)
          : [],
      ),
    ).toContain("webSearch");

    const dashboardQa = await readDetail(DASHBOARD_QA_ROOT_THREAD_ID);
    expect(dashboardQa.events[0]?.data).toMatchObject({
      type: "message",
      actorIdentity: {
        fullName: "Taylor Chen",
        slackUserName: "taylor",
      },
    });
    expect(
      dashboardQa.events.some(
        (event) =>
          event.data.type === "tool_calls" &&
          event.data.assistant !== undefined,
      ),
    ).toBe(true);
    expect(dashboardQa.annotations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "object",
          key: "getsentry/getsentry#21571",
          plugin: "github",
          status: "merged",
        }),
        expect.objectContaining({
          kind: "object",
          key: "getsentry/getsentry#21572",
          plugin: "github",
          status: "open",
        }),
        expect.objectContaining({
          kind: "object",
          key: "getsentry/getsentry#21569",
          plugin: "github",
          status: "draft",
        }),
        expect.objectContaining({
          kind: "object",
          key: "getsentry/sentry#121727",
          plugin: "github",
          status: "merged",
        }),
      ]),
    );
    expect(dashboardQa.annotations).toHaveLength(4);
    expect(dashboardQa.sidebarAnnotations).toEqual([
      {
        icon: "git-merge",
        key: "getsentry/getsentry#21571",
        label: "getsentry",
      },
      {
        icon: "git-pull-request",
        key: "getsentry/getsentry#21572",
        label: "getsentry",
      },
      {
        icon: "circle-dashed",
        key: "getsentry/getsentry#21569",
        label: "getsentry",
      },
      {
        icon: "git-merge",
        key: "getsentry/sentry#121727",
        label: "sentry",
      },
    ]);
    expect(dashboardQa.unfinishedWork).toBe(true);

    const failed = await readDetail("slack:CQA777:1770014400.000500");
    expect(failed.events.at(-1)?.data).toMatchObject({
      type: "turn_lifecycle",
      state: "failed",
    });

    const privateConversation = await readDetail(
      "slack:DQA123:1770007200.000300",
    );
    expect(privateConversation.eventHistory).toEqual({
      status: "redacted",
      reason: "non_public_conversation",
    });
    expect(privateConversation.events[0]?.data).toMatchObject({
      type: "message",
      redacted: true,
    });

    const long = await readDetail("slack:CQA456:1770021600.000600");
    expect(long.events.map((event) => event.data.type)).toEqual(
      expect.arrayContaining(["compaction"]),
    );
    const historyResponse = await app.fetch(
      new Request(
        `http://localhost/api/threads/${encodeURIComponent(long.threadId)}/events?before=${encodeURIComponent(long.previousCursor!)}`,
      ),
    );
    expect(historyResponse.status).toBe(200);
    const history = threadEventPageSchema.parse(await historyResponse.json());
    expect(history.events.map((event) => event.seq)).toEqual([0]);

    const limitedDetailResponse = await app.fetch(
      new Request(
        `http://localhost/api/threads/${encodeURIComponent(long.threadId)}?limit=2`,
      ),
    );
    const limitedDetail = threadDetailReportSchema.parse(
      await limitedDetailResponse.json(),
    );
    expect(limitedDetail.events).toHaveLength(2);
    expect(limitedDetail.previousCursor).toBeDefined();

    const limitedHistoryResponse = await app.fetch(
      new Request(
        `http://localhost/api/threads/${encodeURIComponent(long.threadId)}/events?before=${encodeURIComponent(limitedDetail.previousCursor!)}&limit=2`,
      ),
    );
    const limitedHistory = threadEventPageSchema.parse(
      await limitedHistoryResponse.json(),
    );
    expect(limitedHistory.events).toHaveLength(2);
    expect(limitedHistory.events.at(-1)!.seq).toBeLessThan(
      limitedDetail.events[0]!.seq,
    );
  });

  it("nests shown Threads under their root and archives children for everyone", async () => {
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      authRequired: false,
      allowedDomains: [],
      mockConversations: true,
    });
    const qaThreads = async () =>
      threadFeedSchema
        .parse(
          await (
            await app.fetch(new Request("http://localhost/api/threads"))
          ).json(),
        )
        .threads.find((item) => item.threadId === DASHBOARD_QA_ROOT_THREAD_ID)
        ?.threads?.map((thread) => thread.threadId);
    const archiveThread = (
      threadId: string,
      archived: boolean,
      applyToChildren?: boolean,
    ) =>
      app.fetch(
        new Request("http://localhost/api/threads/archive", {
          body: JSON.stringify({
            applyToChildren,
            archived,
            threads: [{ threadId, lastSeenAt: NOW }],
          }),
          headers: { "content-type": "application/json" },
          method: "POST",
        }),
      );

    try {
      await expect(qaThreads()).resolves.toEqual([DASHBOARD_QA_THREAD_ID]);
      const archivedThread = threadDetailReportSchema.parse(
        await (
          await app.fetch(
            new Request(
              `http://localhost/api/threads/${encodeURIComponent(DASHBOARD_QA_ARCHIVED_THREAD_ID)}`,
            ),
          )
        ).json(),
      );
      expect(archivedThread).toMatchObject({
        agentTree: [
          { threadId: DASHBOARD_QA_ROOT_THREAD_ID, kind: "thread" },
          { threadId: DASHBOARD_QA_ARCHIVED_THREAD_ID, kind: "thread" },
        ],
        kind: "thread",
        parentThreadId: DASHBOARD_QA_ROOT_THREAD_ID,
        archivedAt: expect.any(String),
      });
      // The child-agents report keeps archived Threads for "Show archived".
      const childAgents = threadChildAgentsReportSchema.parse(
        await (
          await app.fetch(
            new Request(
              `http://localhost/api/threads/${encodeURIComponent(DASHBOARD_QA_ROOT_THREAD_ID)}/agents`,
            ),
          )
        ).json(),
      );
      expect(
        childAgents.agents.map(({ threadId, kind, archivedAt }) => ({
          threadId,
          kind,
          archivedAt,
        })),
      ).toEqual([
        {
          threadId: DASHBOARD_QA_THREAD_ID,
          kind: "thread",
          archivedAt: null,
        },
        {
          threadId: DASHBOARD_QA_ARCHIVED_THREAD_ID,
          kind: "thread",
          archivedAt: archivedThread.archivedAt,
        },
        expect.objectContaining({ kind: "task" }),
        expect.objectContaining({ kind: "task" }),
      ]);

      // The Thread has a nested Thread, so it archives with its children.
      expect(
        (await archiveThread(DASHBOARD_QA_THREAD_ID, true, true)).status,
      ).toBe(200);
      await expect(qaThreads()).resolves.toBeUndefined();
      expect(
        (await archiveThread(DASHBOARD_QA_ARCHIVED_THREAD_ID, false)).status,
      ).toBe(200);
      await expect(qaThreads()).resolves.toEqual([
        DASHBOARD_QA_ARCHIVED_THREAD_ID,
      ]);

      // Like the API, a Task with an unarchived child needs applyToChildren,
      // and its child cannot be restored while the Task is archived.
      const planId = DASHBOARD_QA_CHILD_IDS[0]!;
      const refused = await archiveThread(planId, true);
      expect(refused.status).toBe(409);
      await expect(refused.json()).resolves.toEqual({
        error:
          "1 child conversation is not archived. Pass applyToChildren to archive it too.",
      });
      expect((await archiveThread(planId, true, true)).status).toBe(200);
      const restoreChild = await archiveThread(`${planId}:claim-check`, false);
      expect(restoreChild.status).toBe(409);
      await expect(restoreChild.json()).resolves.toEqual({
        error: `Conversation ${planId} above this one is archived. Restore it first.`,
      });
    } finally {
      resetMockThreadViewerState();
    }
  });

  it("loads canonical child conversations through the ordinary detail route", async () => {
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      authRequired: false,
      allowedDomains: [],
      mockConversations: true,
    });
    const parentPath = `http://localhost/api/threads/${encodeURIComponent(
      DASHBOARD_QA_ROOT_THREAD_ID,
    )}`;
    const parentResponse = await app.fetch(new Request(parentPath));
    const parent = threadDetailReportSchema.parse(await parentResponse.json());
    const version = {
      [THREAD_DETAIL_VERSION_HEADER]: parentResponse.headers.get(
        THREAD_DETAIL_VERSION_HEADER,
      )!,
    };
    const unchanged = await app.fetch(
      new Request(parentPath, { headers: version }),
    );
    expect(unchanged.status).toBe(304);
    // The mailbox changes apart from the version, so a poll gets it alone.
    const withMailbox = await app.fetch(
      new Request(`${parentPath}?mailbox=true`, { headers: version }),
    );
    expect(withMailbox.status).toBe(200);
    expect(
      threadUnchangedDetailWithMailboxSchema.parse(await withMailbox.json())
        .mailbox.threadId,
    ).toBe(DASHBOARD_QA_ROOT_THREAD_ID);
    const childIds = parent.events.flatMap((event) =>
      event.data.type === "subagent" && event.data.status === "running"
        ? [event.data.childThreadId]
        : [],
    );
    expect(childIds.length).toBeGreaterThan(0);

    for (const childId of childIds) {
      const response = await app.fetch(
        new Request(
          `http://localhost/api/threads/${encodeURIComponent(childId)}`,
        ),
      );
      expect(response.status).toBe(200);
      const child = threadDetailReportSchema.parse(await response.json());
      expect(child.threadId).toBe(childId);
      expect(child.events.length).toBeGreaterThan(0);
    }
  });
});

describe("dashboard mock sends", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetMockDashboardState();
  });

  // The API reads the app context when it is built, so build it per test.
  let app: ReturnType<typeof createDashboardApp>;
  beforeEach(() => {
    app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      authRequired: false,
      allowedDomains: [],
      mockConversations: true,
    });
  });
  const post = (path: string, body: unknown) =>
    app.fetch(
      new Request(`http://localhost/api${path}`, {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
        method: "POST",
      }),
    );
  const readDetail = async (threadId: string) =>
    threadDetailReportSchema.parse(
      await (
        await app.fetch(
          new Request(
            `http://localhost/api/threads/${encodeURIComponent(threadId)}`,
          ),
        )
      ).json(),
    );
  const readFeedIds = async () =>
    threadFeedSchema
      .parse(
        await (
          await app.fetch(new Request("http://localhost/api/threads"))
        ).json(),
      )
      .threads.map((conversation) => conversation.threadId);
  const messages = (detail: ThreadDetailReport) =>
    detail.events.flatMap(({ data }) =>
      data.type === "message" ? [`${data.role}: ${data.text}`] : [],
    );

  it("starts a Conversation that shows a working Turn, then a fixed reply", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const created = await post("/threads", {
      idempotencyKey: "new-1",
      message: "Draw the release checklist",
    });
    expect(created.status).toBe(200);
    const accepted = (await created.json()) as {
      threadId: string;
      messageId: string;
      status: string;
    };
    expect(accepted.status).toBe("accepted");
    expect(await readFeedIds()).toContain(accepted.threadId);

    const working = await readDetail(accepted.threadId);
    expect(working).toMatchObject({
      displayTitle: "Draw the release checklist",
      isParticipant: true,
      status: "working",
      surface: "api",
    });
    expect(messages(working)).toEqual(["user: Draw the release checklist"]);

    vi.advanceTimersByTime(2_000);
    const replied = await readDetail(accepted.threadId);
    expect(replied.status).toBe("done");
    expect(messages(replied)).toEqual([
      "user: Draw the release checklist",
      "assistant: Mock reply. No agent ran.\n\n> Draw the release checklist",
    ]);

    const retry = await post("/threads", {
      idempotencyKey: "new-1",
      message: "Draw the release checklist",
    });
    await expect(retry.json()).resolves.toEqual({
      ...accepted,
      status: "duplicate",
    });

    // A Quick question at the reply copies the end of its Turn too.
    const fork = await post(
      `/threads/${encodeURIComponent(accepted.threadId)}/quick-questions`,
      {
        idempotencyKey: "fork-1",
        messageId: `mock-reply:${accepted.messageId}`,
        quote: "Mock reply",
      },
    );
    const { threadId: forkId } = (await fork.json()) as {
      threadId: string;
    };
    expect(
      (await readDetail(forkId)).events.flatMap(({ data }) =>
        data.type === "turn_lifecycle" ? [data.state] : [],
      ),
    ).toEqual(["started", "succeeded"]);
  });

  it("adds a send to a fixture Conversation", async () => {
    const before = await readDetail(DASHBOARD_QA_ROOT_THREAD_ID);
    const response = await post(
      `/threads/${encodeURIComponent(DASHBOARD_QA_ROOT_THREAD_ID)}/messages`,
      { idempotencyKey: "append-1", message: "One more thing" },
    );
    expect(response.status).toBe(200);
    const after = await readDetail(DASHBOARD_QA_ROOT_THREAD_ID);
    expect(after.status).toBe("working");
    expect(messages(after)).toEqual([
      ...messages(before),
      "user: One more thing",
    ]);
  });

  it("keeps a Quick question unlisted", async () => {
    const fork = await post(
      `/threads/${encodeURIComponent(DASHBOARD_QA_ROOT_THREAD_ID)}/quick-questions`,
      {
        idempotencyKey: "quick-1",
        messageId: "qa-assistant",
        quote: "the plan",
      },
    );
    expect(fork.status).toBe(200);
    const { threadId } = (await fork.json()) as {
      threadId: string;
    };
    const asked = await post(
      `/threads/${encodeURIComponent(threadId)}/messages`,
      { idempotencyKey: "quick-ask-1", message: "Why this order?" },
    );
    expect(asked.status).toBe(200);

    const thread = await readDetail(threadId);
    expect(thread).toMatchObject({
      canAskQuickQuestion: false,
      forkedFrom: { threadId: DASHBOARD_QA_ROOT_THREAD_ID },
    });
    expect(messages(thread).at(-1)).toBe("user: Why this order?");
    expect(await readFeedIds()).not.toContain(threadId);
    expect(
      (await readDetail(DASHBOARD_QA_ROOT_THREAD_ID)).forks,
    ).toBeUndefined();
  });
});

describe("dashboard mock Spaces", () => {
  afterEach(() => {
    resetMockDashboardState();
  });

  let app: ReturnType<typeof createDashboardApp>;
  beforeEach(() => {
    app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      authRequired: false,
      allowedDomains: [],
      mockConversations: true,
    });
  });
  const patch = (path: string, body: unknown) =>
    app.fetch(
      new Request(`http://localhost/api${path}`, {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      }),
    );
  const archivedAt = async (threadId: string) =>
    threadDetailReportSchema.parse(
      await (
        await app.fetch(
          new Request(
            `http://localhost/api/threads/${encodeURIComponent(threadId)}`,
          ),
        )
      ).json(),
    ).archivedAt;

  it("restores only the Conversations that the Space's archive archived", async () => {
    // Both roots are in the Billing migration Space.
    const billing = "6f1c2a7e-3b4d-4e5f-8a6b-7c8d9e0f1a21";
    const onItsOwn = "internal:history-6";
    const withTheSpace = "internal:questions-qa";
    const archived = await app.fetch(
      new Request("http://localhost/api/threads/archive", {
        body: JSON.stringify({
          applyToChildren: true,
          threads: [{ threadId: onItsOwn, lastSeenAt: NOW }],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      }),
    );
    expect(archived.status).toBe(200);
    const ownArchive = await archivedAt(onItsOwn);
    expect(ownArchive).toBeTruthy();

    expect(
      (await patch(`/spaces/${billing}/archive`, { archived: true })).status,
    ).toBe(200);
    expect(await archivedAt(withTheSpace)).toBeTruthy();
    // The Space's archive leaves the earlier archive as it was.
    expect(await archivedAt(onItsOwn)).toBe(ownArchive);

    expect(
      (await patch(`/spaces/${billing}/archive`, { archived: false })).status,
    ).toBe(200);
    expect(await archivedAt(withTheSpace)).toBeFalsy();
    expect(await archivedAt(onItsOwn)).toBe(ownArchive);
  });
});
