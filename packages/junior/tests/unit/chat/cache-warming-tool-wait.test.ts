import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai/compat";
import { cacheWarmingSavingsReportSchema } from "@/api/schema";
import { NO_REPLY_GAP_MS } from "@/chat/cache-warming/model";
import type { ModelRequest } from "@/chat/cache-warming/request";
import { createToolWaitWarmer } from "@/chat/cache-warming/tool-wait";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import * as Sentry from "@/chat/sentry";
import { useAppContext } from "../../fixtures/app-context";
import { signedInJuniorApi } from "../../fixtures/viewer-api";
import { deferred } from "../../fixtures/thread-work";
import { useSentryCapture } from "../../fixtures/sentry";
import { useDatabase } from "../../fixtures/sql";
import {
  mockTitleModel,
  type TitleModelRequest,
} from "../../fixtures/title-model";

useDatabase();

const testApp = useAppContext();
const sentry = useSentryCapture();

const warmups: TitleModelRequest[] = [];

function answerWarmups(waitFor?: Promise<unknown>): Promise<void> {
  const requested = deferred();
  mockTitleModel("", {
    cacheReadTokens: 60_000,
    onRequest: (request) => {
      warmups.push(request);
      requested.resolve();
    },
    ...(waitFor ? { waitFor } : undefined),
  });
  return requested.promise;
}

function warmupSpans(spans: Parameters<typeof Sentry.spanToJSON>[0][]) {
  return spans.filter(
    (span) => Sentry.spanToJSON(span).name === "cache_warming.warmup",
  );
}

async function warmupsSettled(): Promise<void> {
  while (
    warmupSpans(sentry.endedSpans).length <
    warmupSpans(sentry.startedSpans).length
  ) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function elapse(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= MINUTE) {
    await vi.advanceTimersByTimeAsync(Math.min(MINUTE, left));
    await warmupsSettled();
  }
}

const MINUTE = 60_000;
const GAPS_KEY = "junior:cache_warming:gaps:tool_wait";
const OPEN_WAIT_KEY =
  "junior:cache_warming:tool_wait:open:local:test:tool-wait";
const model = resolveGatewayModel("anthropic/claude-opus-5.5");
const context: Context = {
  systemPrompt: "Answer from the lookup result.",
  messages: [{ role: "user", content: "Look it up.", timestamp: 1 }],
};

function message(
  stopReason: AssistantMessage["stopReason"],
  cacheRead = 60_000,
): AssistantMessage {
  return {
    role: "assistant",
    content:
      stopReason === "toolUse"
        ? [{ type: "toolCall", id: "call-1", name: "lookup", arguments: {} }]
        : [{ type: "text", text: "Done." }],
    api: "anthropic-messages",
    provider: "vercel-ai-gateway",
    model: model.id,
    usage: {
      input: 10,
      output: 10,
      cacheRead,
      cacheWrite: 0,
      totalTokens: cacheRead + 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: 1,
  };
}

function request(): ModelRequest {
  return {
    model,
    context,
    cacheRetention: "short",
    startedAtMs: Date.now(),
  };
}

async function seedToolWaits(waitMs: number) {
  const state = testApp().state;
  await state.connect();
  for (let i = 0; i < 20; i++) {
    await state.appendToList(GAPS_KEY, waitMs);
  }
}

describe("tool wait cache warming", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    warmups.length = 0;
    void answerWarmups();
  });

  afterEach(async () => {
    await warmupsSettled();
    vi.useRealTimers();
    await testApp().state.delete(GAPS_KEY);
    await testApp().state.delete(OPEN_WAIT_KEY);
  });

  it("warms while recorded tool waits say the tool returns soon", async () => {
    await seedToolWaits(8 * MINUTE);
    const warmer = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await warmer.record(request(), message("toolUse"));

    await elapse(30 * MINUTE);

    expect(warmups).toHaveLength(2);
    expect(warmups[0]).toMatchObject({
      model: model.id,
      max_tokens: 1,
      messages: [
        {
          role: "user",
          content: [expect.objectContaining({ text: "Look it up." })],
        },
      ],
      system: [expect.objectContaining({ text: context.systemPrompt })],
    });
    warmer.stop();
  });

  it("warms for tools that return a few TTLs later", async () => {
    await seedToolWaits(10 * MINUTE);
    const warmer = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await warmer.record(request(), message("toolUse"));

    await elapse(30 * MINUTE);

    expect(warmups).toHaveLength(3);
    warmer.stop();
  });

  it("does not warm without recorded tool waits or for a small prefix", async () => {
    const warmer = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await warmer.record(request(), message("toolUse"));
    await elapse(10 * MINUTE);
    await seedToolWaits(8 * MINUTE);
    await warmer.record(request(), message("toolUse", 1_000));
    await elapse(10 * MINUTE);

    expect(warmups).toEqual([]);
    warmer.stop();
  });

  it("does not warm after a request that outlived its cache", async () => {
    await seedToolWaits(8 * MINUTE);
    const warmer = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await warmer.record(
      { ...request(), startedAtMs: Date.now() - 6 * MINUTE },
      message("toolUse"),
    );
    await elapse(MINUTE);

    expect(warmups).toEqual([]);
    warmer.stop();
  });

  it("stops when the run ends, also during a warmup", async () => {
    await seedToolWaits(8 * MINUTE);
    const warmupAnswered = deferred();
    const warmupRequested = answerWarmups(warmupAnswered.promise);
    const warmer = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await warmer.record(request(), message("toolUse"));

    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    await warmupRequested;
    expect(warmups).toHaveLength(1);
    warmer.stop();
    warmupAnswered.resolve();
    await elapse(30 * MINUTE);
    expect(warmups).toHaveLength(1);
  });

  it("counts the warmup cost and the savings of a warmed tool wait", async () => {
    vi.setSystemTime(new Date("2031-04-01T12:00:00.000Z"));
    await seedToolWaits(8 * MINUTE);
    const warmer = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await warmer.record(request(), message("toolUse"));
    await elapse(7 * MINUTE);
    expect(warmups).toHaveLength(1);
    await warmer.record(request(), message("stop"));
    await warmupsSettled();

    const response = await (
      await signedInJuniorApi(testApp(), "reader@example.com")
    ).request("http://localhost/api/cache-warming/savings?days=1");
    const { totals } = cacheWarmingSavingsReportSchema.parse(
      await response.json(),
    );
    const read = (60_000 * model.cost.cacheRead) / 1_000_000;
    const write = (60_000 * model.cost.cacheWrite) / 1_000_000;
    const warmupCost =
      read + (model.cost.input + model.cost.output) / 1_000_000;
    const close = (usd: number) => expect.closeTo(usd, 3);
    expect(totals).toMatchObject({
      idlePeriods: 1,
      hits: 1,
      savedUsd: close(write - read),
      warmupCostUsd: close(warmupCost),
      oracleSavingsUsd: close(write - 2.1 * read),
      unwarmedIdlePeriods: 0,
    });
  });

  it("counts the savings of a tool wait that a slice yield cut off", async () => {
    vi.setSystemTime(new Date("2031-04-02T12:00:00.000Z"));
    const yielded = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await yielded.record(request(), message("toolUse"));
    vi.advanceTimersByTime(6 * MINUTE);
    yielded.toolsReturned();
    await yielded.end();
    vi.advanceTimersByTime(MINUTE);
    const resumed = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await resumed.record(request(), message("stop"));

    const response = await (
      await signedInJuniorApi(testApp(), "reader@example.com")
    ).request("http://localhost/api/cache-warming/savings?days=1");
    const { totals } = cacheWarmingSavingsReportSchema.parse(
      await response.json(),
    );
    const read = (60_000 * model.cost.cacheRead) / 1_000_000;
    const write = (60_000 * model.cost.cacheWrite) / 1_000_000;
    expect(totals).toMatchObject({
      idlePeriods: 1,
      hits: 1,
      savedUsd: expect.closeTo(write - read, 3),
    });
  });

  it("leaves a wait that an answer tool ended to the idle period", async () => {
    vi.setSystemTime(new Date("2031-04-03T12:00:00.000Z"));
    const answered = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await answered.record(request(), message("toolUse"));
    answered.toolsReturned();
    await answered.end(true);
    vi.advanceTimersByTime(7 * MINUTE);
    const next = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await next.record(request(), message("stop"));

    const response = await (
      await signedInJuniorApi(testApp(), "reader@example.com")
    ).request("http://localhost/api/cache-warming/savings?days=1");
    const { totals } = cacheWarmingSavingsReportSchema.parse(
      await response.json(),
    );
    expect(totals.idlePeriods).toBe(0);
  });

  it("records only tool waits that can change a decision", async () => {
    const warmer = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await warmer.record(request(), message("toolUse"));
    vi.advanceTimersByTime(30_000);
    await warmer.record(request(), message("toolUse"));
    vi.advanceTimersByTime(3 * MINUTE);
    await warmer.record(request(), message("stop"));
    await warmer.end();

    expect(await testApp().state.getList<number>(GAPS_KEY)).toEqual([
      3 * MINUTE,
    ]);
  });

  it("records a wait that the run end cut off as no return, and one whose tools returned as its wait", async () => {
    const short = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await short.record(request(), message("toolUse"));
    vi.advanceTimersByTime(30_000);
    await short.end();
    const long = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await long.record(request(), message("toolUse"));
    vi.advanceTimersByTime(3 * MINUTE);
    await long.end();

    const yielded = createToolWaitWarmer(
      testApp(),
      "local:test:tool-wait",
      "main",
    );
    await yielded.record(request(), message("toolUse"));
    vi.advanceTimersByTime(6 * MINUTE);
    yielded.toolsReturned();
    vi.advanceTimersByTime(MINUTE);
    await yielded.end();

    expect(await testApp().state.getList<number>(GAPS_KEY)).toEqual([
      NO_REPLY_GAP_MS,
      6 * MINUTE,
    ]);
  });
});
