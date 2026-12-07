import { eq, sql } from "drizzle-orm";
import * as z from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readConversationRunMetrics } from "@/chat/conversations/metrics";
import type { EngineQueue } from "@/core/engine-context";
import { stopTurns } from "@/core/turn/schedule";
import { sweepTurns } from "@/core/turn/sweep";
import { TURN_ENDED_TOPIC } from "@/core/turn/topic";
import { publishWake } from "@/core/turn/wake";
import { juniorTurns } from "@/db/schema";
import { sweepDeliveries } from "@/delivery/sweep";
import { setModelReplies } from "../fixtures/ai-emulator";
import { resetTestEnv } from "../fixtures/stub-env";
import { messageTurnId, MOVE_EVERY_INPUT } from "../fixtures/turn-engine";
import type { TurnHarness } from "../fixtures/turn-harness";
import {
  bashCallReply,
  createSignInHarness,
  createSignInHelpers,
  LINK_TTL_MS,
  resetSignInTest,
} from "../fixtures/turn-sign-in";
import type { AppContext } from "@/app/context";

// Core sends the Turn-ended message after the commit that ends the Turn. When
// that send fails, the host's Turn-ended consumer must still run for the
// Turn: its metrics, main's end event and the close of its open sign-ins.

const conversationMessageSchema = z.looseObject({ conversationId: z.string() });

// The app with the eval OAuth provider, which resetSignInTest builds.
let app: AppContext;
const testApp = () => app;

let harness: TurnHarness;
const { conversationStatus, sendFromWeb, webPrompt } = createSignInHelpers(
  testApp,
  () => harness,
);

/** Runs a person's Turn on the web until it waits on their sign-in. */
async function waitOnSignIn(): Promise<string> {
  harness = await createSignInHarness(testApp());
  await setModelReplies([bashCallReply()]);
  const { turnId } = await sendFromWeb("List my issues.");
  await harness.runUntilIdle();
  await expect(harness.turn(turnId)).resolves.toMatchObject({
    state: "waiting",
  });
  await expect(webPrompt()).resolves.toBeDefined();
  await expect(conversationStatus()).resolves.toBe("needs_input");
  return turnId;
}

/** Injected fault: the next send of the Turn's Turn-ended message fails. */
function failNextTurnEnded(turnId: string): void {
  const send = harness.queue.send.bind(harness.queue);
  let failed = false;
  vi.spyOn(harness.queue, "send").mockImplementation(
    async (topic, payload, options) => {
      if (
        !failed &&
        topic === TURN_ENDED_TOPIC &&
        messageTurnId(payload) === turnId
      ) {
        failed = true;
        throw new Error("The queue is down");
      }
      return send(topic, payload, options);
    },
  );
}

/**
 * The harness's context with a queue that takes only this Conversation's
 * messages. The database is shared, so the sweeps also find other tests'
 * work.
 */
function sweepContext() {
  const queue: EngineQueue = {
    messagingSystem: harness.queue.messagingSystem,
    wakeTopic: harness.engineCtx.queue.wakeTopic,
    createCallback: (consumer) => harness.queue.createCallback(consumer),
    send: async (topic, payload, options) => {
      const parsed = conversationMessageSchema.safeParse(payload);
      if (parsed.data?.conversationId !== harness.conversationId) {
        return {};
      }
      return harness.queue.send(topic, payload, options);
    },
  };
  return { ...harness.engineCtx, queue };
}

/**
 * Gives every recovery that exists a chance: queued messages, time past
 * every queue delay, and both sweeps on a Turn that ended long enough ago.
 */
async function recover(turnId: string): Promise<void> {
  await harness.runUntilIdle();
  await harness.advanceTime(LINK_TTL_MS / 1000 + 1);
  await harness.runUntilIdle();
  const ago = sql`now() - make_interval(mins => 10)`;
  await harness.engineCtx.executor
    .db()
    .update(juniorTurns)
    .set({ endedAt: ago, updatedAt: ago })
    .where(eq(juniorTurns.id, turnId));
  await sweepTurns(sweepContext());
  await sweepDeliveries(sweepContext());
  await harness.runUntilIdle();
}

/** Asserts that the host's Turn-ended consumer ran for the Turn. */
async function expectTurnEndedHandled(turnId: string): Promise<void> {
  await expect(
    readConversationRunMetrics(harness.engineCtx.executor, {
      conversationId: harness.conversationId,
      runId: turnId,
    }),
  ).resolves.toEqual(
    expect.objectContaining({ durationMs: expect.any(Number) }),
  );
  const ends = await testApp().stores.events.loadEventsOfType(
    harness.conversationId,
    "turn_completed",
  );
  expect(ends.map(({ data }) => data)).toEqual([
    expect.objectContaining({ turnId, outcome: "cancelled" }),
  ]);
  await expect(webPrompt()).resolves.toBeUndefined();
}

describe("a Turn-ended message whose send fails", () => {
  beforeEach(async () => {
    app = await resetSignInTest();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetTestEnv();
  });

  it("still runs the Turn-ended work of a stopped Turn", async () => {
    const turnId = await waitOnSignIn();
    failNextTurnEnded(turnId);

    const stopped = await stopTurns(
      harness.engineCtx,
      harness.conversationId,
      MOVE_EVERY_INPUT,
    );
    expect(stopped.turnIds).toEqual([turnId]);
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
    });
    await recover(turnId);

    await expectTurnEndedHandled(turnId);
  });

  it("still runs the Turn-ended work of a wait that the sweep expires", async () => {
    const turnId = await waitOnSignIn();
    await harness.engineCtx.executor
      .db()
      .update(juniorTurns)
      .set({ waitUntil: sql`now() - make_interval(mins => 1)` })
      .where(eq(juniorTurns.id, turnId));
    failNextTurnEnded(turnId);

    await expect(sweepTurns(sweepContext())).rejects.toThrow(
      "The queue is down",
    );
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "wait_expired",
    });
    await recover(turnId);

    await expectTurnEndedHandled(turnId);
    await expect(conversationStatus()).resolves.toBe("idle");
  });

  // A wake that fails is delivered again, and the redelivery sends each
  // Turn-ended message that no send recorded. A sign-in wait has no end now,
  // so this is a wait from before that, whose wake was already sent.
  it("still runs the Turn-ended work of a wait that its wake expires", async () => {
    const turnId = await waitOnSignIn();
    await harness.engineCtx.executor
      .db()
      .update(juniorTurns)
      .set({ waitUntil: sql`now() - make_interval(mins => 1)` })
      .where(eq(juniorTurns.id, turnId));
    failNextTurnEnded(turnId);

    await publishWake(harness.engineCtx, harness.conversationId);
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "wait_expired",
    });
    await expectTurnEndedHandled(turnId);
    await expect(conversationStatus()).resolves.toBe("idle");
  });
});
