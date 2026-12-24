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
import { loadAgentHistory } from "@/core/history/read";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorThreadEvents } from "@/db/schema";
import { turnCompaction } from "@/turn-steps/compaction";
import { installGateway } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import {
  appendToTurn,
  commitExchange,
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
const SUMMARY = "The person asked for the deploy checksum.";
const BELOW_IDLE_MARK = 190_000;

type Gateway = Awaited<ReturnType<typeof installGateway>>;

function observeWith(gateway: Gateway, observations: string, times = 24) {
  for (let index = 0; index < times; index += 1) {
    gateway.replyObject("Extract NEW observations", { observations });
  }
}

async function prepare(
  app: AppContext,
  sent: readonly BackgroundCompactionMessage[],
) {
  const model = summaryStream(SUMMARY);
  expect(sent).toHaveLength(1);
  await processBackgroundCompaction(app, sent[0]!, {
    streamFn: model.streamFn,
  });
  return model.requests;
}

async function endLongTurn(app: AppContext) {
  const turnId = await commitTurn(
    engine.fixture.sql,
    THREAD_ID,
    longTurn(FIRST_ASK, BELOW_IDLE_MARK),
  );
  return await endTurn(app, THREAD_ID, turnId);
}

function turnStartStep(app: AppContext, requests: Context[]): Step {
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
      bot: { contextWindowTokens: 1_000_000 },
    }),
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
  it("prepares observations below the idle mark and swaps them in at the next Turn start", async () => {
    const app = distillingApp(testApp());
    await optIn(app.sql, THREAD_ID);
    observeWith(await installGateway(), OBSERVATION);
    expect(BELOW_IDLE_MARK).toBeLessThan(
      getAgentIdleCompactionMarkTokens(
        MODEL.id,
        app.config.bot.contextWindowTokens,
      ),
    );

    const sent = await endLongTurn(app);
    expect(await prepare(app, sent)).toEqual([]);
    const [prepared] = await eventsOfType("compaction_prepared");
    expect(prepared!.payload).toMatchObject({
      outcome: "ready",
      markSeq: sent[0]!.markSeq,
      summary: expect.stringContaining(OBSERVATION),
      coveredSeq: expect.any(Number),
    });
    expect(prepared!.payload["coveredSeq"]).toBeLessThan(sent[0]!.markSeq);

    await engine.addTestInput(ASK);
    const requests: Context[] = [];
    await engine.wake(turnStartStep(app, requests));

    const messages = JSON.stringify(requests[0]!.messages);
    expect(messages).toContain(OBSERVATION);
    expect(messages).toContain(FIRST_ASK);
    expect(messages).toContain("result 13 checksum");
    expect(messages).not.toContain(`${EARLY_RESULT} checksum`);
    expect(await eventsOfType("compaction")).toHaveLength(1);
  });

  it("keeps raw history and prepares nothing below the idle mark when the person has not opted in", async () => {
    const app = distillingApp(testApp());
    await installGateway();

    expect(await endLongTurn(app)).toEqual([]);
    await engine.addTestInput(ASK);
    const requests: Context[] = [];
    await engine.wake(turnStartStep(app, requests));

    expect(JSON.stringify(requests[0]!.messages)).toContain(
      `${EARLY_RESULT} checksum`,
    );
    expect(await eventsOfType("compaction")).toEqual([]);
  });

  it("writes the normal summary in the same job when the observer fails", async () => {
    const app = distillingApp(testApp());
    await optIn(app.sql, THREAD_ID);
    const gateway = await installGateway();
    observeWith(gateway, OBSERVATION, 1);
    observeWith(gateway, "", 1);

    expect(await prepare(app, await endLongTurn(app))).toHaveLength(1);

    const prepared = await eventsOfType("compaction_prepared");
    expect(prepared.map(({ payload }) => payload)).toEqual([
      expect.objectContaining({ outcome: "ready", summary: SUMMARY }),
    ]);
    expect(prepared[0]!.payload).not.toHaveProperty("coveredSeq");
  });

  it("reads only the history after the earlier observations in the next job", async () => {
    const app = distillingApp(testApp());
    await optIn(app.sql, THREAD_ID);
    const gateway = await installGateway();
    observeWith(gateway, OBSERVATION, 13);
    await prepare(app, await endLongTurn(app));
    const first = (await eventsOfType("compaction_prepared"))[0]!;

    await commitTurn(engine.fixture.sql, THREAD_ID, [
      person("And build 7422?", Date.now()),
      ...toolPairs(["late 0", "late 1", "late 2", "late 3"], Date.now()),
    ]);
    const next = await installGateway();
    observeWith(next, LATER_OBSERVATION, 5);
    const sent = await endTurn(
      app,
      THREAD_ID,
      await commitExchange(engine.fixture.sql, THREAD_ID, 260_000),
    );
    expect(await prepare(app, sent)).toEqual([]);

    const second = (await eventsOfType("compaction_prepared"))[1]!;
    expect(second.payload["coveredSeq"]).toBeGreaterThan(
      Number(first.payload["coveredSeq"]),
    );
    expect(second.payload["summary"]).toContain(OBSERVATION);
    expect(second.payload["summary"]).toContain(LATER_OBSERVATION);
  });

  it("swaps observations requested during a long Turn at the threshold and keeps every later result", async () => {
    const app = distillingApp(testApp());
    const { sql } = engine.fixture;
    await optIn(app.sql, THREAD_ID);
    observeWith(await installGateway(), OBSERVATION);
    const { contextWindowTokens } = app.config.bot;
    const mark = getAgentBackgroundCompactionMarkTokens(
      MODEL.id,
      contextWindowTokens,
    );
    const start = Date.now() - 10_000;
    const names = Array.from({ length: 22 }, (_, index) => `step ${index}`);
    const turnId = await commitTurn(sql, THREAD_ID, [
      person(ASK, start),
      ...toolPairs(names, start, { input: mark, cacheRead: 0, cacheWrite: 0 }),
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
    const turn: ClaimedTurn = {
      turnId,
      threadId: THREAD_ID,
      leaseEpoch: 0,
      stepSeq: 0,
      attempts: 1,
      resumedFrom: [],
      resumed: false,
      tookOverExpiredLease: false,
    };
    const call = async () =>
      await beforeModelCall(
        turn,
        modelCallRequest(await loadHistory()),
        AbortSignal.timeout(30_000),
      );

    expect(await call()).toBeUndefined();
    expect(await prepare(app, sent)).toEqual([]);
    await appendToTurn(
      sql,
      THREAD_ID,
      turnId,
      toolPairs(["new 0", "new 1", "new 2", "new 3", "new 4"], start + 100),
    );
    const swapped = JSON.stringify(await call());

    expect(swapped).toContain(OBSERVATION);
    expect(swapped).not.toContain("step 0 checksum");
    for (const kept of ["step 21", "new 0", "new 4"]) {
      expect(swapped).toContain(`${kept} checksum`);
    }
  });
});
