import { and, asc, eq, inArray } from "drizzle-orm";
import type { Context } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "@/app/context";
import { processBackgroundCompaction } from "@/chat/compaction/background-compaction";
import type { BackgroundCompactionMessage } from "@/chat/compaction/background-compaction-queue";
import { getAgentIdleCompactionMarkTokens } from "@/chat/pi/context-budget";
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

async function endLongTurn(app: AppContext, inputTokens = BELOW_IDLE_MARK) {
  const turnId = await commitTurn(
    engine.fixture.sql,
    THREAD_ID,
    longTurn(FIRST_ASK, inputTokens),
  );
  return await endTurn(app, THREAD_ID, turnId);
}

async function endLaterTurn(app: AppContext, results: number) {
  const start = Date.now();
  const turnId = await commitTurn(engine.fixture.sql, THREAD_ID, [
    person("And build 7422?", start),
    ...toolPairs(
      Array.from({ length: results }, (_, index) => `late ${index}`),
      start,
    ),
    assistant([{ type: "text", text: "Still running." }], start + 100, {
      input: BELOW_IDLE_MARK,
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
  type: "compaction" | "compaction_prepared" | "tool_result",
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
  it("stores segments during a long Turn, well below the idle mark", async () => {
    const app = distillingApp(testApp());
    const { sql } = engine.fixture;
    await optIn(app.sql, THREAD_ID);
    const gateway = await installGateway();
    observeWith(gateway, OBSERVATION);
    const { contextWindowTokens } = app.config.bot;
    const start = Date.now() - 10_000;
    const inputTokens = 45_000;
    expect(inputTokens).toBeLessThan(
      getAgentIdleCompactionMarkTokens(MODEL.id, contextWindowTokens),
    );
    const turnId = await commitTurn(sql, THREAD_ID, [
      person(ASK, start),
      ...toolPairs(["step 0", "step 1", "step 2"], start, {
        input: inputTokens,
        cacheRead: 0,
        cacheWrite: 0,
      }),
    ]);
    const sent: BackgroundCompactionMessage[] = [];
    const beforeModelCall = turnCompaction({
      app,
      client: stepWith(app, []).client,
      bot: { contextWindowTokens },
      backgroundCompactionQueue: {
        send: async (message) => void sent.push(message),
      },
    });
    const call = async () =>
      await beforeModelCall(
        claimedTurn(turnId),
        modelCallRequest(await loadHistory()),
        AbortSignal.timeout(30_000),
      );

    expect(await call()).toBeUndefined();
    expect(await call()).toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(await runJobs(app, sent.splice(0))).toEqual([]);
    expect(sources(gateway).join()).toContain("step 0 checksum");
    expect(
      (await loadSegments(app, THREAD_ID)).map(({ observations }) =>
        observations.split("\n").at(-1),
      ),
    ).toEqual([OBSERVATION, OBSERVATION]);

    expect(await call()).toBeUndefined();
    expect(sent).toEqual([]);
    expect(await eventsOfType("compaction")).toEqual([]);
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

    expect(await runJobs(app, await endLongTurn(app, idleMark))).toHaveLength(
      1,
    );
    expect(await loadSegments(app, THREAD_ID)).toHaveLength(1);
    expect(await eventsOfType("compaction_prepared")).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          outcome: "ready",
          summary: SUMMARY,
        }),
      }),
    ]);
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

  it("merges the oldest segments over the budget and keeps the newest five", async () => {
    const app = distillingApp(testApp(), SMALL_WINDOW);
    await optIn(app.sql, THREAD_ID);
    const gateway = await installGateway();
    const long = `${OBSERVATION} ${"detail ".repeat(1_500)}`;
    observeWith(gateway, long);
    gateway.replyObject("Merge the segments", { observations: MERGED });

    await runJobs(app, await endLongTurn(app));

    const stored = await loadSegments(app, THREAD_ID);
    const merged = stored.at(-1)!;
    expect(merged).toMatchObject({
      generation: 1,
      observations: MERGED,
      replaces: stored.slice(0, -6).map(({ seq }) => seq),
    });
    const swapped = await swapOnIdle(app);
    expect(swapped).toContain("The deploy of build 7421 is done.");
    expect(swapped).not.toContain(`${EARLY_RESULT} checksum`);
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
