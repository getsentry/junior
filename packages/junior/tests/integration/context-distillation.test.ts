import { and, asc, eq, inArray } from "drizzle-orm";
import type { Context } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "@/app/context";
import { processBackgroundCompaction } from "@/chat/compaction/background-compaction";
import type { BackgroundCompactionMessage } from "@/chat/compaction/background-compaction-queue";
import {
  getAgentBackgroundCompactionMarkTokens,
  getAgentIdleCompactionMarkTokens,
} from "@/chat/pi/context-budget";
import { appendHistoryBase } from "@/core/history/base";
import { loadAgentHistory } from "@/core/history/read";
import type { ClaimedTurn } from "@/core/turn/state";
import { loadSegments } from "@/chat/distillation/segments";
import {
  swapPreparedCompactionOnIdle,
  writeCompactionPlan,
} from "@/chat/compaction/context-compaction-swap";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
import { turnCompaction } from "@/turn-steps/compaction";
import { COMPACTION_SUMMARY_PREFIX } from "@/chat/pi/context-compaction-marker";
import { installGateway } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import {
  assistant,
  commitTurn,
  distillingApp,
  EARLY_RESULT,
  endTurn,
  longTurn,
  modelCallRequest,
  optIn,
  person,
  summaryStream,
  toolPairs,
} from "../fixtures/distillation";
import { createAssistantMessage } from "../fixtures/model-stream";
import { mockRetrievalModels } from "../fixtures/retrieval-models";
import { buildJuniorSqlThread } from "../fixtures/sql";
import {
  MODEL,
  startTurnEngine,
  stepWith,
  THREAD_ID,
  type Step,
  type TurnEngine,
} from "../fixtures/turn-engine";

const testApp = useAppContext();
let engine: TurnEngine;

beforeEach(async () => {
  engine = await startTurnEngine(testApp(), { appDatabase: true });
});

afterEach(async () => {
  await engine.close();
});

const FIRST_ASK = "Find the deploy checksum.";
const ASK = "Check the deploy.";
const OBSERVATION = "(10:00) 🔴 The deploy checksum of build 7421 is 9f3a.";
const LATER_OBSERVATION = "(11:00) 🟡 Build 7422 is still running.";
const MERGED = "### Current State\nThe deploy of build 7421 is done.";
const SUMMARY = "The person asked for the deploy checksum.";
const BELOW_IDLE_MARK = 190_000;
const SMALL_WINDOW = 210_000;

const IMAGE_ID = "img-8c21f07ade45393f";
const WRONG_IMAGE_ID = "img-8c21f07ade45393b";
const TRACE_ID = "dbd7956b-e2cd-406f-b455-70e4e3c83b72";

type Gateway = Awaited<ReturnType<typeof installGateway>>;

function observeWith(gateway: Gateway, observations: string, times = 40) {
  for (let index = 0; index < times; index += 1) {
    gateway.replyObject("Extract NEW observations", { observations });
  }
}

async function runJobs(
  app: AppContext,
  sent: readonly BackgroundCompactionMessage[],
) {
  const model = summaryStream(SUMMARY);
  for (const message of sent) {
    await processBackgroundCompaction(app, message, {
      streamFn: model.streamFn,
    });
  }
  return model.requests;
}

async function endLongTurn(
  app: AppContext,
  inputTokens = BELOW_IDLE_MARK,
  ask = FIRST_ASK,
) {
  const turnId = await commitTurn(
    engine.fixture.sql,
    THREAD_ID,
    longTurn(ask, inputTokens),
  );
  return await endTurn(app, THREAD_ID, turnId);
}

async function endLaterTurn(
  app: AppContext,
  results: number,
  inputTokens = BELOW_IDLE_MARK,
) {
  const start = Date.now();
  const turnId = await commitTurn(engine.fixture.sql, THREAD_ID, [
    person("And build 7422?", start),
    ...toolPairs(
      Array.from({ length: results }, (_, index) => `late ${index}`),
      start,
    ),
    assistant([{ type: "text", text: "Still running." }], start + 100, {
      input: inputTokens,
      cacheRead: 0,
      cacheWrite: 0,
    }),
  ]);
  return await endTurn(app, THREAD_ID, turnId);
}

function smallWindowStep(app: AppContext, requests: Context[]): Step {
  const step = stepWith(app, [
    createAssistantMessage({ type: "text", text: "Done." }),
  ]);
  const client = {
    complete: (
      request: Parameters<typeof step.client.complete>[0],
      signal: AbortSignal,
    ) => {
      requests.push(request.context);
      return step.client.complete(request, signal);
    },
  };
  return {
    ...step,
    client,
    beforeModelCall: turnCompaction({
      app,
      client,
      bot: { contextWindowTokens: SMALL_WINDOW },
    }),
  };
}

async function swapAtThreshold(app: AppContext) {
  await engine.addTestInput(ASK);
  const requests: Context[] = [];
  await engine.wake(smallWindowStep(app, requests));
  return requests;
}

async function swapOnIdle(app: AppContext) {
  await swapPreparedCompactionOnIdle({
    app,
    threadId: THREAD_ID,
    modelId: MODEL.id,
    contextWindowTokens: app.config.bot.contextWindowTokens,
    requestOverheadTokens: 0,
    shouldReplace: () => true,
    write: writeCompactionPlan,
  });
  return JSON.stringify(
    (await loadHistory()).entries.map(({ message }) => message),
  );
}

const sources = (gateway: Gateway) =>
  gateway
    .objectRequests()
    .flatMap((request) => request.split("<source-history>")[1] ?? []);

function claimedTurn(turnId: string): ClaimedTurn {
  return {
    turnId,
    threadId: THREAD_ID,
    leaseEpoch: 0,
    stepSeq: 0,
    attempts: 1,
    resumedFrom: [],
    resumed: false,
    tookOverExpiredLease: false,
  };
}

async function eventsOfType(
  type:
    | "compaction"
    | "compaction_prepared"
    | "compaction_requested"
    | "tool_result",
) {
  return await engine.fixture.sql
    .db()
    .select()
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, THREAD_ID),
        inArray(juniorThreadEvents.type, [type]),
      ),
    )
    .orderBy(asc(juniorThreadEvents.seq));
}

const loadHistory = async () =>
  await loadAgentHistory(
    { executor: engine.fixture.sql },
    THREAD_ID,
    new Set(),
  );

describe("context distillation", () => {
  it("stores segments during a long Turn, from the floor and 64k unread tokens", async () => {
    const app = distillingApp(testApp(), SMALL_WINDOW);
    await optIn(app.sql, THREAD_ID);
    const gateway = await installGateway();
    observeWith(gateway, OBSERVATION);
    const contextWindowTokens = SMALL_WINDOW;
    const start = Date.now() - 10_000;
    const sent: BackgroundCompactionMessage[] = [];
    const beforeModelCall = turnCompaction({
      app,
      client: stepWith(app, []).client,
      bot: { contextWindowTokens },
      backgroundCompactionQueue: {
        send: async (message) => void sent.push(message),
      },
    });
    const call = async (results: number, inputTokens: number) => {
      const turnId = await commitTurn(engine.fixture.sql, THREAD_ID, [
        person(ASK, Date.now()),
        ...toolPairs(
          Array.from({ length: results }, (_, index) => `step ${index}`),
          start,
          { input: inputTokens, cacheRead: 0, cacheWrite: 0 },
        ),
      ]);
      await beforeModelCall(
        claimedTurn(turnId),
        modelCallRequest(await loadHistory()),
        AbortSignal.timeout(30_000),
      );
      return sent.splice(0);
    };
    const floor = contextWindowTokens / 4;

    expect(await call(3, floor)).toEqual([]);
    expect(await call(2, floor - 1)).toEqual([]);
    const requested = await call(1, floor);
    expect(requested).toHaveLength(1);
    expect(await call(1, floor)).toEqual([]);

    expect(await runJobs(app, requested)).toEqual([]);
    expect(sources(gateway).join()).toContain("step 0 checksum");
    expect(await loadSegments(app, THREAD_ID)).not.toEqual([]);
    expect(await call(1, floor)).toEqual([]);

    const mark = getAgentBackgroundCompactionMarkTokens(
      MODEL.id,
      contextWindowTokens,
    );
    const atMark = await call(1, mark);
    expect(atMark).toEqual([expect.objectContaining({ job: "distillation" })]);
    expect(await runJobs(app, atMark)).toEqual([]);
    expect(await eventsOfType("compaction_requested")).toEqual([]);
    expect(await eventsOfType("compaction")).toEqual([]);
  });

  it("requests a normal summary when a replacement from segments would not fit", async () => {
    const app = distillingApp(testApp(), SMALL_WINDOW);
    await optIn(app.sql, THREAD_ID);
    observeWith(await installGateway(), OBSERVATION);
    const start = Date.now();
    const ids = Array.from({ length: 8 }, (_, index) => `parallel ${index}`);
    const pairs = toolPairs(ids, start);
    const turnId = await commitTurn(engine.fixture.sql, THREAD_ID, [
      ...longTurn(FIRST_ASK).slice(0, 5),
      assistant(
        ids.map((id) => ({
          type: "toolCall",
          id,
          name: "bash",
          arguments: {},
        })),
        start,
        { input: SMALL_WINDOW * 0.8, cacheRead: 0, cacheWrite: 0 },
      ),
      ...pairs.filter(({ role }) => role === "toolResult"),
    ]);

    expect(await endTurn(app, THREAD_ID, turnId)).toEqual([
      expect.objectContaining({ job: "distillation" }),
      expect.not.objectContaining({ job: "distillation" }),
    ]);
  });

  it("does nothing at the end of a Turn below the floor", async () => {
    const app = distillingApp(testApp());
    await optIn(app.sql, THREAD_ID);

    expect(
      await endLongTurn(app, app.config.bot.contextWindowTokens / 4 - 1),
    ).toEqual([]);
  });

  it("swaps segments in with no summary call and never reads history twice", async () => {
    const app = distillingApp(testApp());
    await optIn(app.sql, THREAD_ID);
    const gateway = await installGateway();
    observeWith(gateway, OBSERVATION);
    expect(await runJobs(app, await endLongTurn(app))).toEqual([]);

    const first = await swapAtThreshold(app);
    expect(first).toHaveLength(1);
    const swapped = JSON.stringify(first[0]!.messages);
    expect(swapped).toContain(OBSERVATION);
    expect(swapped).toContain(FIRST_ASK);
    expect(swapped).not.toContain(`${EARLY_RESULT} checksum`);
    expect(await eventsOfType("compaction")).toHaveLength(1);

    observeWith(gateway, LATER_OBSERVATION);
    const read = gateway.objectRequests().length;
    expect(await runJobs(app, await endLaterTurn(app, 10))).toEqual([]);
    const later = sources(gateway).slice(read).join();
    for (const seen of [
      FIRST_ASK,
      OBSERVATION,
      COMPACTION_SUMMARY_PREFIX,
      `${EARLY_RESULT} checksum`,
      "result 12 checksum",
    ]) {
      expect(later).not.toContain(seen);
    }

    const second = await swapOnIdle(app);
    expect(await eventsOfType("compaction")).toHaveLength(2);
    expect(second).toContain(OBSERVATION);
    expect(second).not.toContain("late 0 checksum");
    expect(second).toContain("late 9 checksum");

    const text = sources(gateway).join();
    for (const { payload, seq } of await eventsOfType("tool_result")) {
      const label = `seq ${seq} tool result (bash, call ${String(payload["toolCallId"])})`;
      expect(text.split(label).length - 1).toBeLessThanOrEqual(1);
    }
    expect(text).toContain("result 13 checksum");
  });

  it("keeps finished segments and uses the normal summary when a segment fails", async () => {
    const app = distillingApp(testApp());
    await optIn(app.sql, THREAD_ID);
    const gateway = await installGateway();
    observeWith(gateway, OBSERVATION, 1);
    observeWith(gateway, "", 1);
    const idleMark = getAgentIdleCompactionMarkTokens(
      MODEL.id,
      app.config.bot.contextWindowTokens,
    );

    expect(await runJobs(app, await endLongTurn(app, idleMark))).toEqual([]);
    expect(await loadSegments(app, THREAD_ID)).toHaveLength(1);
    expect(
      await runJobs(app, await endLaterTurn(app, 1, idleMark)),
    ).toHaveLength(1);
    expect(await eventsOfType("compaction_prepared")).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          outcome: "ready",
          summary: SUMMARY,
        }),
      }),
    ]);
  });

  it("replaces an ID that the observer did not read and keeps the exact ones", async () => {
    const app = distillingApp(testApp());
    await optIn(app.sql, THREAD_ID);
    const line = (image: string) =>
      `(10:00) 🔴 Image ${image} of build 7421 failed on 2026-10-06T10:00:00Z (20261006T100000Z), trace ${TRACE_ID}, commit 10522fb, see …/oauth2/login.ts. [seq 12]`;
    observeWith(await installGateway(), line(WRONG_IMAGE_ID));

    const ask = `Check image ${IMAGE_ID}, trace ${TRACE_ID}, commit 10522fbdd6e5494a.`;
    await runJobs(app, await endLongTurn(app, BELOW_IDLE_MARK, ask));

    const [segment] = await loadSegments(app, THREAD_ID);
    expect(segment!.observations.split("\n").at(-1)).toBe(
      line(
        "img-[ID not exact: read it with readThreadEvent at this line's seq]",
      ),
    );
  });

  it("keeps a normal summary ahead of the segments and does not observe it", async () => {
    const app = distillingApp(testApp());
    await installGateway();
    const mark = getAgentIdleCompactionMarkTokens(
      MODEL.id,
      app.config.bot.contextWindowTokens,
    );
    expect(await runJobs(app, await endLongTurn(app, mark))).toHaveLength(1);
    expect(await swapOnIdle(app)).toContain(SUMMARY);

    await optIn(app.sql, THREAD_ID);
    const gateway = await installGateway();
    observeWith(gateway, OBSERVATION);
    expect(await runJobs(app, await endLaterTurn(app, 14))).toEqual([]);
    const read = sources(gateway).join();
    expect(read).not.toContain(SUMMARY);
    expect(read).not.toContain(FIRST_ASK);
    expect(read).toContain("late 0 checksum");

    const swapped = await swapOnIdle(app);
    expect(await eventsOfType("compaction")).toHaveLength(2);
    expect(swapped.split(SUMMARY)).toHaveLength(2);
    expect(swapped.indexOf(SUMMARY)).toBeLessThan(swapped.indexOf(OBSERVATION));
    expect(swapped).not.toContain("late 0 checksum");
  });

  async function fillBudget(
    app: AppContext,
    gateway: Gateway,
    { fact = "Fact", merged = MERGED, merges = 1 } = {},
  ) {
    for (let index = 0; index < 40; index += 1) {
      gateway.replyObject(
        index === 0 ? `${EARLY_RESULT} checksum` : "Extract NEW observations",
        { observations: `${fact} ${index}. ${"detail ".repeat(1_500)}` },
      );
    }
    for (let index = 0; index < merges; index += 1) {
      gateway.replyObject("Merge the segments", {
        observations: `Part ${index}. ${merged}`,
      });
    }
    await runJobs(app, await endLongTurn(app));
  }

  const factIn = (text: string, fact: number) => text.includes(`Fact ${fact}.`);

  it("keeps the most relevant and the newest segments over the budget, and ranks merged ones again", async () => {
    const app = distillingApp(testApp(), SMALL_WINDOW);
    await optIn(app.sql, THREAD_ID);
    const gateway = await installGateway();
    let relevant = 0;
    const ranked = await mockRetrievalModels({
      rerank: (_query, document) => (factIn(document, relevant) ? 1 : 0),
    });
    await fillBudget(app, gateway);

    expect(ranked.at(-1)!.query).toContain(FIRST_ASK);
    expect(ranked.at(-1)!.question).toContain("latest user instructions");
    expect(ranked.length).toBeGreaterThan(1);
    for (const { documents } of ranked) {
      expect(documents.join("").length).toBeLessThan(110_000);
    }
    const first = await swapOnIdle(app);
    expect(factIn(first, 0)).toBe(true);
    expect(first).toContain("The deploy of build 7421 is done.");
    const stored = await loadSegments(app, THREAD_ID);
    const originals = stored.filter(({ generation }) => generation === 0);
    const merged = stored.at(-1)!;
    expect(merged.generation).toBe(1);
    for (const { seq } of originals.slice(-5)) {
      expect(merged.replaces).not.toContain(seq);
    }
    relevant = originals.findIndex(({ seq }) => merged.replaces!.includes(seq));
    expect(factIn(first, relevant)).toBe(false);

    gateway.replyObject("Merge the segments", { observations: MERGED });
    await runJobs(app, await endLaterTurn(app, 8));
    const second = await swapOnIdle(app);
    expect(factIn(second, relevant)).toBe(true);
    expect(second.split("The deploy of build 7421 is done.")).toHaveLength(2);
  });

  it("merges a large rest in several calls into one segment", async () => {
    const app = distillingApp(testApp());
    await optIn(app.sql, THREAD_ID);
    const gateway = await installGateway();
    await mockRetrievalModels({ rerank: () => undefined });
    await commitTurn(engine.fixture.sql, THREAD_ID, longTurn(FIRST_ASK));
    await fillBudget(app, gateway, { merges: 8 });

    const { generation, observations, replaces } = (
      await loadSegments(app, THREAD_ID)
    ).at(-1)!;
    const calls = gateway
      .objectRequests()
      .filter((request) => request.includes("Merge the segments"));
    expect(generation).toBe(1);
    expect(calls.length).toBeGreaterThan(1);
    expect(observations.match(/Part \d/g)).toHaveLength(calls.length);
    for (const fact of replaces!.keys()) {
      expect(calls.filter((call) => factIn(call, fact))).toHaveLength(1);
    }
  });

  it("replaces an ID in merged text that is in no input segment", async () => {
    const app = distillingApp(testApp(), SMALL_WINDOW);
    await optIn(app.sql, THREAD_ID);
    await commitTurn(engine.fixture.sql, THREAD_ID, [
      person(`Check image ${IMAGE_ID}.`, Date.now() - 120_000),
    ]);
    const gateway = await installGateway();
    await mockRetrievalModels({ rerank: () => undefined });
    await fillBudget(app, gateway, {
      fact: `Image ${IMAGE_ID}, fact`,
      merged: `Kept ${IMAGE_ID}, wrong ${WRONG_IMAGE_ID}. [seq 12]`,
    });

    const { generation, observations } = (
      await loadSegments(app, THREAD_ID)
    ).at(-1)!;
    expect(generation).toBe(1);
    expect(observations).toContain(`Kept ${IMAGE_ID}, wrong img-[ID not exact`);
    expect(observations).not.toContain(WRONG_IMAGE_ID);
  });

  it("keeps the most recent segments when one ranking call fails", async () => {
    const app = distillingApp(testApp(), SMALL_WINDOW);
    await optIn(app.sql, THREAD_ID);
    const gateway = await installGateway();
    const ranked = await mockRetrievalModels({
      rerank: (_query, document) => (factIn(document, 0) ? undefined : 0.5),
    });
    await fillBudget(app, gateway);
    expect(ranked.length).toBeGreaterThan(1);

    const { replaces = [] } = (await loadSegments(app, THREAD_ID)).at(-1)!;
    const originals = (await loadSegments(app, THREAD_ID)).filter(
      ({ generation }) => generation === 0,
    );
    expect(replaces.length).toBeGreaterThan(0);
    expect(replaces).toEqual(
      originals.slice(0, replaces.length).map(({ seq }) => seq),
    );
    expect(originals.length - replaces.length).toBeGreaterThan(5);
  });

  it("uses the segments of the Thread that a child forked", async () => {
    const app = distillingApp(testApp());
    await optIn(app.sql, THREAD_ID);
    observeWith(await installGateway(), OBSERVATION);
    await runJobs(app, await endLongTurn(app));
    const { entries, historyVersion } = await loadHistory();
    const inherited = await loadSegments(app, THREAD_ID);
    const { fixture } = engine;
    const childId = `${THREAD_ID}:child`;
    await fixture.sql
      .db()
      .insert(juniorThreads)
      .values(buildJuniorSqlThread({ threadId: childId }));
    await appendHistoryBase(
      fixture.sql,
      childId,
      {
        sourceThreadId: THREAD_ID,
        historyVersion,
        throughSeq: entries.at(-1)!.seq,
      },
      Date.now(),
    );

    expect(await loadSegments(app, childId)).toEqual(
      inherited.filter(({ seq }) => seq <= entries.at(-1)!.seq),
    );
  });
});
