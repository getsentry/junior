import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import type { Context } from "@earendil-works/pi-ai/compat";
import { setThreadArchive } from "@/threads/archive";
import { cacheWarmingSavingsReportSchema } from "@/api/schema";
import { NO_REPLY_GAP_MS, WARMUP_MARGIN_MS } from "@/chat/cache-warming/model";
import {
  cancelWatch,
  createTimerWatch,
  createWatch,
} from "@/chat/events/store";
import { defineJuniorPlugins } from "@/plugins";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import { mockTitleModel } from "../../fixtures/title-model";
import { createCacheWarmingRecorder } from "@/chat/cache-warming/recorder";
import { runCacheWarmup } from "@/chat/cache-warming/warmup";
import {
  MINUTE,
  threadId,
  workThreadId,
  childConversationId,
  openWorkThreadId,
  timerThreadId,
  parentThreadId,
  automationThreadId,
  model,
  context,
  finalReply,
  definitionsKey,
  turnOf,
  endTurn,
  endTurnWithAnswerTool,
  startChildAgent,
  scheduledHorizon,
  scheduledWarmup,
  segmentGaps,
  sentCacheWarmups,
  type QueuedApp,
} from "../../fixtures/cache-warming-idle";
import { useAppContext } from "../../fixtures/app-context";
import { signedInJuniorApi } from "../../fixtures/viewer-api";
import { useInProcessQueue } from "../../fixtures/in-process-queue";
import { createTestApp } from "../../fixtures/test-app";
import { useDatabase } from "../../fixtures/sql";
import { modelStreamFor } from "@/chat/pi/model-streams";

useDatabase();

const baseApp = useAppContext();
const queue = useInProcessQueue();
const testApp = (): QueuedApp => ({ ...baseApp(), queue: queue() });

describe("cache warming gap segments", () => {
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const id of [
      threadId,
      workThreadId,
      childConversationId,
      openWorkThreadId,
      timerThreadId,
      parentThreadId,
      automationThreadId,
    ]) {
      await testApp().state.delete(`junior:cache_warming:conversation:${id}`);
    }
  });

  it("records each gap in the segment of the Turn that started the idle period", async () => {
    vi.useFakeTimers();
    await endTurn(testApp(), false);
    vi.advanceTimersByTime(56 * MINUTE);
    await runCacheWarmup(testApp(), scheduledHorizon(testApp()));

    await endTurn(testApp(), true);
    vi.advanceTimersByTime(7 * MINUTE);
    await endTurn(testApp(), true);

    expect(await segmentGaps(testApp(), "system:1:none")).toEqual([
      NO_REPLY_GAP_MS,
    ]);
    expect(await segmentGaps(testApp(), "user:2-3:none")).toEqual([7 * MINUTE]);
    expect(await segmentGaps(testApp(), "user:1:none")).toEqual([]);
    expect(
      await segmentGaps(testApp(), `conversation:${threadId}:system:1:none`),
    ).toEqual([NO_REPLY_GAP_MS]);
    expect(
      await segmentGaps(testApp(), `conversation:${threadId}:user:2-3:none`),
    ).toEqual([7 * MINUTE]);
  });

  it.each(["reply", "noReply", "reportBlocked"])(
    "starts an idle period from the %s call of a child agent's Turn, not of an Automation run with no pending work",
    async (toolName) => {
      vi.useFakeTimers();
      const clearGaps = async () => {
        await testApp().state.delete("junior:cache_warming:gaps:system:1:none");
        await testApp().state.delete(
          `junior:cache_warming:gaps:conversation:${threadId}:system:1:none`,
        );
      };
      await clearGaps();
      try {
        await endTurnWithAnswerTool(testApp(), toolName, "automation");
        await endTurn(testApp(), false, threadId, context, "automation");
        expect(sentCacheWarmups(testApp())).toEqual([]);

        await endTurnWithAnswerTool(testApp(), toolName, "child_agent");
        scheduledWarmup(testApp());
        vi.advanceTimersByTime(4 * MINUTE);
        await endTurn(testApp(), false);

        expect(await segmentGaps(testApp(), "system:1:none")).toEqual([
          4 * MINUTE,
        ]);
      } finally {
        await clearGaps();
      }
    },
  );

  it("starts an idle period from a person's reply in an Automation Conversation", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await endTurn(
      testApp(),
      true,
      `${automationThreadId}:reply`,
      context,
      "automation",
    );

    expect(scheduledWarmup(testApp())).toBeDefined();
  });

  it.each(["timer", "child", "watch"] as const)(
    "starts an idle period from the ending of an Automation run with a pending %s",
    async (pending) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const state = testApp().state;
      const id = pending === "child" ? parentThreadId : automationThreadId;
      const watch =
        pending === "timer"
          ? await createTimerWatch(testApp(), {
              conversationId: id,
              toolCallId: "automation-timer",
              afterMs: 30 * MINUTE,
              intent: "Check the deploy.",
            })
          : pending === "watch"
            ? await createWatch(testApp(), {
                conversationId: id,
                events: ["pull_request.merged"],
                expiresAtMs: Date.now() + 60 * MINUTE,
                intent: "Report the merge.",
                label: "Pull request",
                namespace: "github",
                identifier: "getsentry/junior#1",
                resourceType: "pull_request",
              })
            : undefined;
      if (pending === "child") await startChildAgent(testApp());
      const segment = `system:1:none:${pending === "child" ? "child" : "automation"}`;
      try {
        await endTurn(testApp(), false, id, context, "automation");
        scheduledWarmup(testApp());
        vi.setSystemTime(Date.now() + 4 * MINUTE);
        await endTurn(testApp(), false, id);

        expect(await segmentGaps(testApp(), segment)).toEqual([4 * MINUTE]);
        expect(await segmentGaps(testApp(), "system:1:none")).toEqual([
          4 * MINUTE,
        ]);
      } finally {
        if (watch)
          await cancelWatch(testApp(), {
            conversationId: id,
            id: watch.id,
          });
        for (const key of [segment, "system:1:none"]) {
          await state.delete(`junior:cache_warming:gaps:${key}`);
          await state.delete(
            `junior:cache_warming:gaps:conversation:${id}:${key}`,
          );
        }
      }
    },
  );

  it("records each gap in the segment of the plugin work and archive state when the idle period started", async () => {
    vi.useFakeTimers();
    let work: { open: boolean; finishedAt: Record<string, string> } = {
      open: false,
      finishedAt: {
        [workThreadId]: new Date(Date.now() - MINUTE).toISOString(),
      },
    };
    const created = await createTestApp({
      dashboard: { disabled: true },
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "work",
            displayName: "Work",
            description: "Cache warming work test plugin",
          },
          hooks: {
            unfinishedWork: () => ({
              assignedThreadIds: [workThreadId],
              threadIds: work.open ? [workThreadId] : [],
              finishedWorkAtByThreadId: work.finishedAt,
            }),
          },
        }),
      ]),
    });
    const app: QueuedApp = { ...created.context, queue: queue() };
    const store = app.stores.conversations;
    await store.recordActivity({
      conversationId: workThreadId,
      destination: { platform: "local", conversationId: workThreadId },
      source: "internal",
    });

    await endTurn(app, false, workThreadId);
    vi.advanceTimersByTime(56 * MINUTE);
    await runCacheWarmup(app, scheduledHorizon(app));

    work = { open: true, finishedAt: {} };
    const conversation = await store.get({
      conversationId: workThreadId,
    });
    await setThreadArchive(app, {
      applyToChildren: false,
      archived: true,
      conversationId: workThreadId,
      lastSeenAt: new Date(conversation!.lastActivityAtMs).toISOString(),
    });
    await endTurn(app, false, workThreadId);
    vi.advanceTimersByTime(3 * MINUTE);
    await endTurn(app, false, workThreadId);
    await store.createChild({
      childConversationId,
      kind: "task",
      parentConversationId: workThreadId,
    });
    await endTurn(app, false, childConversationId);
    vi.advanceTimersByTime(2 * MINUTE);
    await endTurn(app, false, childConversationId);

    expect(await segmentGaps(app, "system:1:done")).toEqual([NO_REPLY_GAP_MS]);
    expect(await segmentGaps(app, "archived:open")).toEqual([3 * MINUTE]);
    expect(await segmentGaps(app, "archived:none")).toEqual([2 * MINUTE]);
    expect(await segmentGaps(app, "system:2-3:open")).toEqual([]);
  });

  it("warms a segment with no gaps of its own with the gaps of its parent", async () => {
    const { context: created } = await createTestApp({
      dashboard: { disabled: true },
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "open-work",
            displayName: "Open work",
            description: "Cache warming parent prior test plugin",
          },
          hooks: {
            unfinishedWork: () => ({
              assignedThreadIds: [openWorkThreadId],
              threadIds: [openWorkThreadId],
              finishedWorkAtByThreadId: {},
            }),
          },
        }),
      ]),
    });
    const app: QueuedApp = { ...created, queue: queue() };
    const { state } = app;
    await app.stores.conversations.recordActivity({
      conversationId: openWorkThreadId,
      destination: {
        platform: "local",
        conversationId: openWorkThreadId,
      },
      source: "internal",
    });
    for (let i = 0; i < 20; i++) {
      await state.appendToList(
        "junior:cache_warming:gaps:user:1:none",
        8 * MINUTE,
      );
    }
    try {
      const warmupRequests: unknown[] = [];
      mockTitleModel("", {
        onRequest: (request) => warmupRequests.push(request),
      });
      await endTurn(app, true, openWorkThreadId);
      await runCacheWarmup(app, scheduledWarmup(app));

      expect(await segmentGaps(app, "user:1:open")).toEqual([]);
      expect(warmupRequests).toHaveLength(1);
    } finally {
      await state.delete("junior:cache_warming:gaps:user:1:none");
      await state.delete("junior:cache_warming:breaker:anthropic:outcomes");
    }
  });

  it("does not record a no-reply gap after a reply recorded the real gap", async () => {
    vi.useFakeTimers();
    await endTurn(testApp(), true);
    const horizon = scheduledHorizon(testApp());
    vi.advanceTimersByTime(7 * MINUTE);

    const state = testApp().state;
    const get = state.get.bind(state);
    vi.spyOn(state, "get").mockImplementationOnce(async (key) => {
      const value = await get(key);
      await endTurn(testApp(), true);
      return value;
    });
    await runCacheWarmup(testApp(), horizon);

    expect(await segmentGaps(testApp(), "user:1:none")).toEqual([7 * MINUTE]);
  });

  it("drops a warmup that arrives after the cache expired without counting a miss", async () => {
    vi.useFakeTimers();
    const state = testApp().state;
    for (let i = 0; i < 20; i++) {
      await state.appendToList(
        "junior:cache_warming:gaps:user:1:none",
        8 * MINUTE,
      );
    }
    await endTurn(testApp(), true);
    const warmup = scheduledWarmup(testApp());

    vi.advanceTimersByTime(6 * MINUTE);
    await runCacheWarmup(testApp(), warmup);

    expect(
      await state.getList<number>(
        "junior:cache_warming:breaker:anthropic:outcomes",
      ),
    ).toEqual([]);
    await state.delete("junior:cache_warming:gaps:user:1:none");
  });

  it("sends no warmup while the reply's first request runs", async () => {
    const state = testApp().state;
    for (let i = 0; i < 20; i++) {
      await state.appendToList(
        "junior:cache_warming:gaps:user:1:none",
        8 * MINUTE,
      );
    }
    try {
      await endTurn(testApp(), true);
      const warmup = scheduledWarmup(testApp());
      const reply = createCacheWarmingRecorder(
        testApp(),
        threadId,
        turnOf(true),
        definitionsKey,
      );
      void reply.wrap((() => undefined) as never)(model, context, {});
      await vi.waitFor(async () => {
        expect(
          await state.get(
            `junior:cache_warming:snapshot:${threadId}:${warmup.generation}`,
          ),
        ).toBeNull();
      });

      await runCacheWarmup(testApp(), warmup);
      await reply.record(finalReply);
      expect(
        await state.get(
          `junior:cache_warming:warmups:${threadId}:${warmup.generation}`,
        ),
      ).toBeNull();
    } finally {
      await state.delete("junior:cache_warming:gaps:user:1:none");
    }
  });

  it("schedules the horizon when the warmup send fails", async () => {
    const state = testApp().state;
    for (let i = 0; i < 20; i++) {
      await state.appendToList(
        "junior:cache_warming:gaps:user:1:none",
        8 * MINUTE,
      );
    }
    const app = testApp();
    const send = app.queue.send.bind(app.queue);
    const failingWarmups: QueuedApp = {
      ...app,
      queue: {
        ...app.queue,
        send: async (topic, payload, options) => {
          if ((payload as { kind?: string }).kind === "warmup") {
            throw new Error("queue unavailable");
          }
          return await send(topic, payload, options);
        },
      },
    };
    try {
      await endTurn(failingWarmups, true);
      expect(scheduledHorizon(app).conversationId).toBe(threadId);
      expect(sentCacheWarmups(app).map((sent) => sent.message.kind)).toEqual([
        "horizon",
      ]);
    } finally {
      await state.delete("junior:cache_warming:gaps:user:1:none");
    }
  });

  it("warms an idle period whose request holds an image over the snapshot limit, up to the image limit", async () => {
    const state = testApp().state;
    for (let i = 0; i < 20; i++) {
      await state.appendToList(
        "junior:cache_warming:gaps:user:1:none",
        8 * MINUTE,
      );
    }
    const randomImage = (bytes = 1024 * 1024) =>
      randomBytes(bytes).toString("base64");
    const imageKeyOf = (imageData: string) =>
      `junior:cache_warming:image:${threadId}:${createHash("sha256")
        .update(imageData)
        .digest("hex")}`;
    const data = randomImage();
    const imageKey = imageKeyOf(data);
    const moreImages = Array.from({ length: 3 }, () =>
      randomImage(8 * 1024 * 1024),
    );
    const imageContext: Context = {
      ...context,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "What is in this screenshot?" },
            { type: "image", data, mimeType: "image/png" },
          ],
          timestamp: 1,
        },
      ],
    };
    const requests: Array<Record<string, unknown>> = [];
    mockTitleModel("", {
      onRequest: (request) => requests.push(request),
    });
    try {
      const recorder = createCacheWarmingRecorder(
        testApp(),
        threadId,
        turnOf(true),
        definitionsKey,
      );
      await (
        await recorder.wrap(modelStreamFor(testApp()))(model, imageContext, {
          apiKey: "test-gateway-key",
        })
      ).result();
      await recorder.record(finalReply);
      const warmup = scheduledWarmup(testApp());
      await runCacheWarmup(testApp(), warmup);

      expect(requests).toHaveLength(2);
      const [turnRequest, warmupRequest] = requests;
      expect(JSON.stringify(warmupRequest!["messages"])).toContain(data);
      for (const field of ["system", "messages", "tools"]) {
        expect(JSON.stringify(warmupRequest![field])).toBe(
          JSON.stringify(turnRequest![field]),
        );
      }

      await endTurn(testApp(), true, threadId, imageContext);
      const next = scheduledWarmup(testApp());
      await state.delete(imageKey);
      await runCacheWarmup(testApp(), next);
      expect(requests).toHaveLength(2);
      expect(
        await state.get(
          `junior:cache_warming:snapshot:${threadId}:${next.generation}`,
        ),
      ).toBeNull();

      const sentBefore = sentCacheWarmups(testApp()).length;
      await endTurn(testApp(), true, threadId, {
        ...imageContext,
        messages: [
          ...imageContext.messages,
          {
            role: "user",
            content: moreImages.map((imageData) => ({
              type: "image" as const,
              data: imageData,
              mimeType: "image/png",
            })),
            timestamp: 2,
          },
        ],
      });
      expect(sentCacheWarmups(testApp())).toHaveLength(sentBefore);
      for (const imageData of [data, ...moreImages]) {
        expect(await state.get(imageKeyOf(imageData))).toBeNull();
      }
    } finally {
      for (const imageData of [data, ...moreImages]) {
        await state.delete(imageKeyOf(imageData));
      }
      await state.delete("junior:cache_warming:gaps:user:1:none");
      await state.delete("junior:cache_warming:breaker:anthropic:outcomes");
    }
  });

  it("counts the savings of each idle period that a call ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2031-03-01T12:00:00.000Z"));
    const state = testApp().state;
    for (let i = 0; i < 20; i++) {
      await state.appendToList(
        "junior:cache_warming:gaps:user:1:none",
        8 * MINUTE,
      );
    }
    mockTitleModel("", { cacheReadTokens: 60_000 });
    const minutesLater = (minutes: number) =>
      vi.setSystemTime(Date.now() + minutes * MINUTE);
    const endTurnWith = async (cacheRead: number, turnContext = context) => {
      const recorder = createCacheWarmingRecorder(
        testApp(),
        threadId,
        turnOf(true),
        definitionsKey,
      );
      void recorder.wrap((() => undefined) as never)(model, turnContext, {});
      await recorder.record({
        ...finalReply,
        usage: {
          ...finalReply.usage,
          cacheRead,
          cacheWrite: 60_000 - cacheRead,
        },
      });
    };
    try {
      const startedAtMs = Date.now();
      await endTurnWith(60_000);
      const warmup = scheduledWarmup(testApp());
      vi.setSystemTime(warmup.cacheExpiresAtMs - WARMUP_MARGIN_MS);
      await runCacheWarmup(testApp(), warmup);
      vi.setSystemTime(startedAtMs + 7 * MINUTE);
      await endTurnWith(60_000);
      minutesLater(7);
      await endTurnWith(0);
      minutesLater(4);
      await endTurnWith(60_000, {
        ...context,
        messages: [
          {
            role: "user",
            content: randomBytes(2 * 1024 * 1024).toString("base64"),
            timestamp: 1,
          },
        ],
      });
      minutesLater(7);
      await endTurnWith(0);

      const response = await (
        await signedInJuniorApi(testApp(), "reader@example.com")
      ).request("http://localhost/api/cache-warming/savings?days=1");
      const { totals } = cacheWarmingSavingsReportSchema.parse(
        await response.json(),
      );
      const read = (60_000 * model.cost.cacheRead) / 1_000_000;
      const write = (60_000 * model.cost.cacheWrite) / 1_000_000;
      const close = (usd: number) => expect.closeTo(usd, 3);
      expect(totals).toMatchObject({
        idlePeriods: 3,
        hits: 1,
        savedUsd: close(write - read),
        warmupCostUsd: close(read),
        oracleSavingsUsd: close(3 * (write - 2.1 * read)),
        unwarmedIdlePeriods: 1,
        unwarmedOracleSavingsUsd: close(write - 2.1 * read),
      });
    } finally {
      await state.delete("junior:cache_warming:gaps:user:1:none");
      await state.delete("junior:cache_warming:breaker:anthropic:outcomes");
    }
  });

  it("warms only short-retention requests of fixed-TTL caches whose write costs more than a read", async () => {
    const warmupsAfterTurn = async (
      modelId: string,
      cacheRetention?: "short" | "long",
    ) => {
      const sentBefore = sentCacheWarmups(testApp()).length;
      await testApp().state.delete(
        `junior:cache_warming:conversation:${threadId}`,
      );
      const base = vi.fn();
      const recorder = createCacheWarmingRecorder(
        testApp(),
        threadId,
        turnOf(true),
        definitionsKey,
      );
      void recorder.wrap(base as never)(
        resolveGatewayModel(modelId),
        context,
        cacheRetention ? { cacheRetention } : {},
      );
      await recorder.record({ ...finalReply, model: modelId });
      const sent = sentCacheWarmups(testApp())
        .slice(sentBefore)
        .map(({ message }) => message);
      const warmup = sent.find((message) => message.kind === "warmup");
      return {
        sentRetention: base.mock.calls[0]?.[2]?.cacheRetention,
        warmups: sent.length,
        ttlMinutes: warmup
          ? Math.round((warmup.cacheExpiresAtMs - Date.now()) / 60_000)
          : undefined,
      };
    };

    expect(await warmupsAfterTurn("anthropic/claude-opus-5.5")).toEqual({
      sentRetention: "short",
      warmups: 2,
      ttlMinutes: 5,
    });
    expect(await warmupsAfterTurn("alibaba/qwen3.7-plus")).toMatchObject({
      warmups: 2,
      ttlMinutes: 5,
    });
    expect(await warmupsAfterTurn("openai/gpt-5.6-sol")).toMatchObject({
      warmups: 2,
      ttlMinutes: 30,
    });
    expect(await warmupsAfterTurn("openai/gpt-5.5")).toMatchObject({
      warmups: 0,
    });
    expect(
      await warmupsAfterTurn("anthropic/claude-opus-5.5", "long"),
    ).toMatchObject({ sentRetention: "long", warmups: 0 });
  });
});
