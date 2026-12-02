import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { publishEndedTurns } from "@/core/turn/ended";
import { TurnFailedError } from "@/core/turn/failure";
import {
  appendInput,
  placeInputs,
  reconcileTurn,
  stopTurns,
} from "@/core/turn/schedule";
import { sweepTurns } from "@/core/turn/sweep";
import { TURN_ENDED_TOPIC } from "@/core/turn/topic";
import { juniorIdentities, juniorTurns } from "@/db/schema";
import { turnGroupKey } from "@/turn-steps/group-key";
import {
  createAssistantMessage,
  fakeModelClient,
} from "../fixtures/model-stream";
import {
  CONVERSATION_ID,
  MAX_ATTEMPTS,
  messageTurnId,
  PLACE_EVERY_INPUT,
  sendCallReply,
  sendTool,
  signInCallReply,
  startTurnEngine,
  stepWith,
  waitTool,
  type TurnEngine,
} from "../fixtures/turn-engine";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

// Each path that ends a Turn reports its end to the host once, after the
// commit that records its Turn-ended send. Sending again reports nothing.

const REASON = "auth:plugin:github";
const OTHER = "identity:other";

let engine: TurnEngine;
let turnId: string;

beforeEach(async () => {
  engine = await startTurnEngine(testApp());
  ({ turnId } = engine);
  await engine.fixture.sql.db().insert(juniorIdentities).values({
    createdAt: new Date(),
    id: OTHER,
    kind: "user",
    provider: "slack",
    providerSubjectId: "U456",
    providerTenantId: "T123",
    updatedAt: new Date(),
  });
});

afterEach(async () => {
  await engine.close();
});

/** Appends an input from another person, which waits for a placement. */
async function inputFromOther(delivery: "interrupt" | "defer") {
  const source = {
    kind: "slack",
    teamId: "T123",
    channelId: "C123",
    visibility: "public",
  } as const;
  await appendInput(engine.engineCtx, {
    conversationId: CONVERSATION_ID,
    actorIdentityId: OTHER,
    groupKey: turnGroupKey(OTHER, source),
    payload: { text: "Something else." },
    idempotencyKey: `slack-event:${randomUUID()}`,
    sentAt: new Date(),
    source,
    destination: null,
    destinationKey: null,
    delivery,
  });
}

/** Supersedes the test's Turn with another person's interrupt. */
async function supersede() {
  await inputFromOther("interrupt");
  await placeInputs(engine.engineCtx, CONVERSATION_ID, PLACE_EVERY_INPUT);
}

/** Runs the model step that calls the wait tool, then the tool step. */
async function waitStep() {
  const step = stepWith(testApp(), [signInCallReply()], [waitTool(REASON)]);
  await engine.advance(step);
  await engine.advance(step);
}

/** Makes the test's Turn wait on `REASON`. */
async function waitOnReason() {
  await engine.addTestInput("Open the PR.");
  await waitStep();
  await expect(engine.readTurn()).resolves.toMatchObject({ state: "waiting" });
}

async function expireWait() {
  await engine.fixture.sql
    .db()
    .update(juniorTurns)
    .set({ waitUntil: sql`now() - interval '1 second'` })
    .where(eq(juniorTurns.id, turnId));
}

/** The Turns whose Turn-ended message the queue holds. */
function endsSent() {
  return engine.queue
    .pending(TURN_ENDED_TOPIC)
    .map((message) => messageTurnId(message.payload));
}

/** The report of the test's Turn. */
function reportOf(outcome: string) {
  return expect.objectContaining({ turnId, outcome });
}

/** Only a model step's commit that ends the Turn gives its last reply. */
function lastReplies() {
  return engine.turnEnds.map((report) => report.lastReply);
}

describe("the end report of a core Turn", () => {
  it("reports a completed Turn once with its stored times, inputs and last reply, and not again on a later send", async () => {
    await engine.addTestInput("How many Turns?");
    await engine.addTestInput("And how many failed?");

    await engine.advance(
      stepWith(
        testApp(),
        [createAssistantMessage({ type: "text", text: "Three." })],
        [sendTool([])],
      ),
    );
    await reconcileTurn(engine.engineCtx, turnId);
    await publishEndedTurns(engine.engineCtx, CONVERSATION_ID);
    expect(endsSent()).toEqual([turnId]);

    const turn = await engine.readTurn();
    expect(engine.turnEnds).toEqual([
      {
        conversationId: CONVERSATION_ID,
        turnId,
        startedAtMs: turn.startedAt!.getTime(),
        endedAtMs: turn.endedAt!.getTime(),
        outcome: "completed",
        failureCode: undefined,
        inputCount: 2,
        lastReply: {
          reply: expect.objectContaining({
            role: "assistant",
            content: [expect.objectContaining({ text: "Three." })],
          }),
          request: {
            baseSystemPrompt: expect.any(String),
            tools: [expect.objectContaining({ name: "send" })],
            model: expect.objectContaining({ reasoning: expect.any(String) }),
          },
        },
      },
    ]);
  });

  it("gives the reply that calls tools as the last reply of a Turn superseded during its model step", async () => {
    await engine.addTestInput("Send it.");
    const { client } = stepWith(testApp(), [sendCallReply()]);

    await engine.advance({
      client: {
        complete: async (request, signal) => {
          await supersede();
          return await client.complete(request, signal);
        },
      },
      tools: [sendTool([])],
    });

    expect(engine.turnEnds).toEqual([reportOf("cancelled")]);
    expect(lastReplies()[0]?.reply.content).toEqual([
      expect.objectContaining({ type: "toolCall", name: "send" }),
    ]);
  });

  it("reports a Turn that a model failure ends", async () => {
    await engine.addTestInput("How many Turns?");

    await engine.advance({
      client: fakeModelClient([
        {
          type: "message",
          message: createAssistantMessage({
            type: "error",
            errorMessage: "400 Invalid request",
          }),
        },
      ]),
    });

    expect(engine.turnEnds).toEqual([
      expect.objectContaining({
        turnId,
        outcome: "failed",
        failureCode: "model_failed",
      }),
    ]);
    expect(lastReplies()).toEqual([undefined]);
  });

  it("reports a Turn that the host's TurnFailedError ends", async () => {
    await engine.addTestInput("How many Turns?");

    await engine.advance({
      tools: () =>
        Promise.reject(
          new TurnFailedError("The tools could not be built", {
            failureCode: "step_failed",
          }),
        ),
    });

    expect(engine.turnEnds).toEqual([reportOf("failed")]);
    expect(lastReplies()).toEqual([undefined]);
  });

  it("reports a Turn whose attempts are used up", async () => {
    const failure = new Error("The model settings could not be read");
    const modelSettings = () => Promise.reject(failure);
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      await expect(engine.advance({ modelSettings })).rejects.toBe(failure);
    }
    expect(engine.turnEnds).toEqual([]);

    await engine.advance({ modelSettings });

    expect(engine.turnEnds).toEqual([reportOf("failed")]);
    expect(lastReplies()).toEqual([undefined]);
  });

  it("reports a Turn that a stop cancels before it ran, with no start", async () => {
    await engine.addTestInput("How many Turns?");

    await stopTurns(engine.engineCtx, CONVERSATION_ID);

    expect(engine.turnEnds).toEqual([
      expect.objectContaining({
        turnId,
        outcome: "cancelled",
        startedAtMs: undefined,
        inputCount: 1,
      }),
    ]);
    expect(lastReplies()).toEqual([undefined]);
  });

  it("reports a Turn that a placement supersedes between its steps", async () => {
    await engine.addTestInput("Send it.");
    await engine.advance(
      stepWith(testApp(), [sendCallReply()], [sendTool([])]),
    );
    await expect(engine.readTurn()).resolves.toMatchObject({ state: "queued" });

    await supersede();

    expect(engine.turnEnds).toEqual([reportOf("cancelled")]);
    expect(lastReplies()).toEqual([undefined]);
  });

  it("sends and reports a superseded Turn that ends at the release of a failed step", async () => {
    await engine.addTestInput("How many Turns?");
    const failure = new Error("The model settings could not be read");

    await expect(
      engine.advance({
        modelSettings: async () => {
          await supersede();
          throw failure;
        },
      }),
    ).rejects.toBe(failure);

    expect(endsSent()).toEqual([turnId]);
    expect(engine.turnEnds).toEqual([reportOf("cancelled")]);
    expect(lastReplies()).toEqual([undefined]);
  });

  it("reports an older waiting Turn that a newer wait on the same reason cancels", async () => {
    await waitOnReason();
    await inputFromOther("defer");

    await waitStep();

    expect(engine.turnEnds).toEqual([reportOf("cancelled")]);
    expect(lastReplies()).toEqual([undefined]);
  });

  it("reports a waiting Turn that a wake ends at its wait_until", async () => {
    await waitOnReason();
    await expireWait();

    await engine.wake({});

    expect(engine.turnEnds).toEqual([reportOf("cancelled")]);
    expect(lastReplies()).toEqual([undefined]);
  });

  it("reports a waiting Turn that the sweep ends at its wait_until", async () => {
    await waitOnReason();
    await expireWait();

    await sweepTurns(engine.engineCtx);

    expect(engine.turnEnds).toEqual([reportOf("cancelled")]);
    expect(lastReplies()).toEqual([undefined]);
  });
});
