import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STEP_DEADLINE_BUFFER_MS } from "@/core/turn/advance";
import { appendInput } from "@/core/turn/schedule";
import { markEndWorkDone } from "@/core/turn/state";
import { juniorIdentities, juniorTurns } from "@/db/schema";
import { turnGroupKey } from "@/turn-inputs/group-key";
import {
  createAssistantMessage,
  fakeModelClient,
} from "../fixtures/model-stream";
import {
  THREAD_ID,
  startTurnEngine,
  stepWith,
  type Step,
  type TurnEngine,
} from "../fixtures/turn-engine";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const DEADLINE_LEASE_MS = STEP_DEADLINE_BUFFER_MS + 300;
const OTHER = "identity:other";

let engine: TurnEngine;

beforeEach(async () => {
  engine = await startTurnEngine(testApp());
});

afterEach(async () => {
  await engine.close();
});

const cutOff = (): Step => ({
  client: fakeModelClient([
    { type: "text", text: "Too late.", waitFor: "abort" },
  ]),
});

describe("the step facts of a core Turn", () => {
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
  it("is lease_lost when another worker took the Turn during the step", async () => {
    await engine.addTestInput("How many Turns?");
    const reply = stepWith(testApp(), [
      createAssistantMessage({ type: "text", text: "Three." }),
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
            return reply.client.complete(request, signal);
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
    await appendInput(engine.engineCtx, {
      threadId: THREAD_ID,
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
