import { desc, eq } from "drizzle-orm";
import type { Context } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "@/app/context";
import { juniorThreadEvents } from "@/db/schema";
import { turnCompaction } from "@/turn-steps/compaction";
import { installGateway } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  commitTurn,
  distillingApp,
  EARLY_RESULT,
  longTurn,
  observe,
  optIn,
} from "../fixtures/distillation";
import {
  stepWith,
  startTurnEngine,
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

async function recordedObservations() {
  return (await eventsOfType("structured_event")).filter((row) =>
    JSON.stringify(row.payload).includes("observations_recorded"),
  );
}

async function eventsOfType(type: string) {
  return await engine.fixture.sql
    .db()
    .select()
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.threadId, THREAD_ID))
    .orderBy(desc(juniorThreadEvents.seq))
    .then((rows) => rows.filter((row) => row.type === type));
}

describe("context distillation", () => {
  it("records observations after a long Turn and replaces older history with them at the next Turn", async () => {
    const app = distillingApp(testApp());
    await optIn(engine.fixture.sql, THREAD_ID);
    const gateway = await installGateway();
    for (let index = 0; index < 12; index += 1) {
      gateway.replyObject("Extract NEW observations", {
        observations: OBSERVATION,
      });
    }

    await observe(
      app,
      THREAD_ID,
      await commitTurn(engine.fixture.sql, THREAD_ID, longTurn(FIRST_ASK)),
    );

    expect(await recordedObservations()).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          content: expect.objectContaining({
            observations: expect.any(String),
          }),
        }),
      }),
    ]);

    await engine.addTestInput(ASK);
    const requests: Context[] = [];
    await engine.wake(turnStartStep(app, requests));

    const sent = JSON.stringify(requests[0]!.messages);
    expect(sent).toContain(OBSERVATION);
    expect(sent).toContain(FIRST_ASK);
    expect(sent).not.toContain(EARLY_RESULT);
    expect(await eventsOfType("compaction")).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          details: expect.objectContaining({ reason: "distillation" }),
        }),
      }),
    ]);
  });

  it("keeps raw history when the person who started the Thread has not opted in", async () => {
    const app = distillingApp(testApp());
    await installGateway();

    await observe(
      app,
      THREAD_ID,
      await commitTurn(engine.fixture.sql, THREAD_ID, longTurn(FIRST_ASK)),
    );
    await engine.addTestInput(ASK);
    const requests: Context[] = [];
    await engine.wake(turnStartStep(app, requests));

    expect(await recordedObservations()).toEqual([]);
    expect(JSON.stringify(requests[0]!.messages)).toContain(EARLY_RESULT);
    expect(await eventsOfType("compaction")).toEqual([]);
  });
});
