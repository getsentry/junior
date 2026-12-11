import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolDefinition } from "@/core/tool";
import { STEP_DEADLINE_BUFFER_MS } from "@/core/turn/advance";
import { appendInput } from "@/core/turn/schedule";
import { markEndWorkDone } from "@/core/turn/state";
import { juniorIdentities, juniorTurns } from "@/db/schema";
import { turnGroupKey } from "@/turn-steps/group-key";
import {
  createAssistantMessage,
  fakeModelClient,
} from "../fixtures/model-stream";
import {
  CONVERSATION_ID,
  sendTool,
  signInCallReply,
  startTurnEngine,
  stepWith,
  waitTool,
  type Step,
  type TurnEngine,
} from "../fixtures/turn-engine";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

// Core reports each step's facts and each wake's outcome to the host in
// neutral terms. The host's names for them are in
// turn-failure-capture.test.ts.

// A lease whose step reaches its deadline 300 ms after the invocation starts.
const DEADLINE_LEASE_MS = STEP_DEADLINE_BUFFER_MS + 300;
const OTHER = "identity:other";

let engine: TurnEngine;

beforeEach(async () => {
  engine = await startTurnEngine(testApp());
});

afterEach(async () => {
  await engine.close();
});

/** A tool like `send` named `name`, which runs alone when `sequential`. */
function namedTool(name: string, sequential = false): ToolDefinition {
  return sequential
    ? { ...sendTool([]), name, sequential }
    : { ...sendTool([]), name };
}

function callsReply(names: string[]) {
  return createAssistantMessage({
    type: "toolCalls",
    calls: names.map((name, index) => ({
      name,
      arguments: {},
      id: `call-${index}`,
    })),
  });
}

const text = (reply: string) =>
  createAssistantMessage({ type: "text", text: reply });

/** A model request that the deadline cuts off. */
const cutOff = (): Step => ({
  client: fakeModelClient([
    { type: "text", text: "Too late.", waitFor: "abort" },
  ]),
});

describe("the step facts of a core Turn", () => {
  it("reports each tool batch's call count and its sequential tools, and nothing for a model request", async () => {
    await engine.addTestInput("Deploy it twice, then send it.");
    const tools = [
      namedTool("zeta", true),
      namedTool("deploy", true),
      namedTool("send"),
    ];

    await engine.wake(
      stepWith(
        testApp(),
        [callsReply(["zeta", "deploy", "deploy", "send"]), text("Done.")],
        tools,
      ),
    );

    expect(engine.stepFacts).toEqual([
      {
        kind: "tool_batch",
        callCount: 4,
        sequentialToolNames: ["zeta", "deploy"],
      },
    ]);
  });

  it("reports a batch with no sequential tools", async () => {
    await engine.addTestInput("Send it twice.");

    await engine.wake(
      stepWith(
        testApp(),
        [callsReply(["send", "send"]), text("Sent.")],
        [namedTool("send")],
      ),
    );

    expect(engine.stepFacts).toEqual([
      { kind: "tool_batch", callCount: 2, sequentialToolNames: [] },
    ]);
  });

  it("reports the deadline that cuts off a model request, with the step's budget", async () => {
    await engine.addTestInput("How many Turns?");

    await engine.advance(cutOff(), DEADLINE_LEASE_MS);

    expect(engine.stepFacts).toEqual([
      {
        kind: "deadline_reached",
        budgetMs: expect.any(Number),
        remainingMs: expect.any(Number),
      },
    ]);
    const [fact] = engine.stepFacts;
    if (fact?.kind !== "deadline_reached") throw new Error("No deadline");
    expect(fact.budgetMs).toBeGreaterThan(0);
    expect(fact.budgetMs).toBeLessThanOrEqual(300);
    expect(fact.remainingMs).toBeGreaterThanOrEqual(0);
    expect(fact.remainingMs).toBeLessThan(fact.budgetMs);
  });
});

describe("the outcome of a wake", () => {
  it("is idle when no Turn can be claimed", async () => {
    await engine.addTestInput("How many Turns?");
    await engine.wake(stepWith(testApp(), [text("Three.")]));

    await expect(engine.wake({})).resolves.toBe("idle");
  });

  it("is ended when its last step ended the Turn", async () => {
    await engine.addTestInput("How many Turns?");

    await expect(
      engine.wake(stepWith(testApp(), [text("Three.")])),
    ).resolves.toBe("ended");
  });

  it("is waiting when its last step made the Turn wait", async () => {
    await engine.addTestInput("Open the PR.");

    await expect(
      engine.wake(
        stepWith(
          testApp(),
          [signInCallReply()],
          [waitTool("auth:plugin:github")],
        ),
      ),
    ).resolves.toBe("waiting");
  });

  it("is yielded when the Turn runs again in a later wake", async () => {
    await engine.addTestInput("How many Turns?");

    await expect(engine.wake(cutOff(), DEADLINE_LEASE_MS)).resolves.toBe(
      "yielded",
    );
  });

  it("is lease_lost when another worker took the Turn during the step", async () => {
    await engine.addTestInput("How many Turns?");
    const reply = stepWith(testApp(), [text("Three.")]);

    await expect(
      engine.wake({
        client: {
          complete: async (request, signal) => {
            await engine.fixture.sql
              .db()
              .update(juniorTurns)
              .set({
                leaseOwner: "worker-other",
                leaseEpoch: sql`${juniorTurns.leaseEpoch} + 1`,
              })
              .where(eq(juniorTurns.id, engine.turnId));
            return reply.client.complete(request, signal);
          },
        },
      }),
    ).resolves.toBe("lease_lost");
  });

  it("is lease_lost when the lease check finds another worker during the model request", async () => {
    await engine.addTestInput("How many Turns?");
    const waiting = fakeModelClient([
      { type: "text", text: "Too late.", waitFor: "abort" },
    ]);

    await expect(
      engine.wake({
        client: {
          complete: async (request, signal) => {
            await engine.fixture.sql
              .db()
              .update(juniorTurns)
              .set({
                leaseOwner: "worker-other",
                leaseEpoch: sql`${juniorTurns.leaseEpoch} + 1`,
              })
              .where(eq(juniorTurns.id, engine.turnId));
            // The request runs until the lease check aborts it.
            return waiting.complete(request, signal);
          },
        },
      }),
    ).resolves.toBe("lease_lost");
  });

  it("is failed when a Turn failed during the wake, even when a later Turn ended", async () => {
    await engine.fixture.sql.db().insert(juniorIdentities).values({
      createdAt: new Date(),
      id: OTHER,
      kind: "user",
      provider: "slack",
      providerSubjectId: "U456",
      providerTenantId: "T123",
      updatedAt: new Date(),
    });
    await engine.addTestInput("How many Turns?");
    const source = {
      kind: "slack",
      teamId: "T123",
      channelId: "C123",
      visibility: "public",
    } as const;
    // Another person's input waits behind the first Turn, and takes its own
    // Turn in the same wake once the first Turn fails.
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
      delivery: "defer",
    });

    // The failed Turn's end work finishes while the wake goes on, so the
    // later Turn starts in it.
    engine.engineCtx.reportTurnEnded = async (ended) => {
      engine.turnEnds.push(ended);
      await markEndWorkDone(engine.engineCtx, ended.turnId);
    };
    const outcome = await engine.wake({
      client: fakeModelClient([
        { type: "error", errorMessage: "400 Invalid request" },
        { type: "text", text: "Something else, done." },
      ]),
    });

    expect(engine.turnEnds.map((report) => report.outcome)).toEqual([
      "failed",
      "completed",
    ]);
    expect(outcome).toBe("failed");
  });
});
