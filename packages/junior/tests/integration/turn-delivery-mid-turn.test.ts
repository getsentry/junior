import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createVercelConversationWorkQueue } from "@/chat/task-execution/vercel-queue";
import type { EngineContext } from "@/core/engine-context";
import { TURN_ENDED_TOPIC } from "@/core/turn/topic";
import { juniorTurnOutbox } from "@/db/schema";
import { deliverConversation } from "@/delivery/deliver";
import { watchDestination, watchDestinationKey } from "@/delivery/destination";
import { turnEndedConsumer } from "@/turn-steps/turn-ended";
import { useAppContext } from "../fixtures/app-context";
import { createAssistantMessage } from "../fixtures/model-stream";
import { createRecordingDelivery } from "../fixtures/recording-delivery";
import {
  CONVERSATION_ID,
  stepWith,
  startTurnEngine,
  type TurnEngine,
} from "../fixtures/turn-engine";

const testApp = useAppContext();

// Delivery of the replies that a core Turn sends while it runs. Each case
// runs its steps itself, with a recording Delivery.

function reply(text: string) {
  return createAssistantMessage({ type: "text", text });
}

function readOutbox(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
) {
  return executor
    .db()
    .select()
    .from(juniorTurnOutbox)
    .where(eq(juniorTurnOutbox.conversationId, conversationId))
    .orderBy(juniorTurnOutbox.eventSeq);
}

// These cases need a fault or a timing that no edge can give: an input that
// arrives while the model request runs, which makes a Turn with two replies.
describe("Turn delivery with a test step", () => {
  const THREAD_TS = "1718123456.000000";
  const DESTINATION = {
    platform: "slack",
    teamId: "T123",
    channelId: "C123",
    threadTs: THREAD_TS,
  } as const;

  let engine: TurnEngine;
  let turnId: string;
  let recording: ReturnType<typeof createRecordingDelivery>;

  beforeEach(async () => {
    engine = await startTurnEngine(testApp());
    ({ turnId } = engine);
    recording = createRecordingDelivery();
    engine.queue.mount(
      TURN_ENDED_TOPIC,
      turnEndedConsumer(
        engine.engineCtx,
        recording.delivery,
        testApp(),
        createVercelConversationWorkQueue(testApp()),
      ),
    );
  });

  afterEach(async () => {
    await engine.close();
  });

  /** Delivers each delivery message that is due, and returns how many. */
  function deliver() {
    return engine.queue.runUntilIdle(TURN_ENDED_TOPIC);
  }

  /** Runs a step whose reply `text` misses an input that arrives during it. */
  function advanceStepMissingInput(text: string) {
    const step = stepWith(testApp(), [reply(text)]);
    // The reply commits, and the Turn queues the step that answers the input.
    return engine.advance({
      ...step,
      client: {
        complete: async (request, signal) => {
          await engine.addTestInput("And how many failed?", DESTINATION);
          return step.client.complete(request, signal);
        },
      },
    });
  }

  it("sends a reply while its Turn runs, then the Turn's next reply once it ends", async () => {
    await engine.addTestInput("How many Turns?", DESTINATION);
    await advanceStepMissingInput("Three.");
    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "queued",
    });
    await deliverConversation(
      testApp(),
      engine.engineCtx,
      CONVERSATION_ID,
      recording.delivery,
      testApp().config.bot.userName,
      createVercelConversationWorkQueue(testApp()),
    );
    expect(recording.sends()).toEqual([
      { text: "Three.", destination: DESTINATION },
    ]);

    await engine.advance(stepWith(testApp(), [reply("None failed.")]));
    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "completed",
    });
    await deliver();
    expect(recording.sends()).toEqual([
      { text: "Three.", destination: DESTINATION },
      { text: "None failed.", destination: DESTINATION },
    ]);
    await expect(
      readOutbox(engine.engineCtx, CONVERSATION_ID),
    ).resolves.toEqual([
      expect.objectContaining({ turnId, state: "sent", attempts: 0 }),
      expect.objectContaining({ turnId, state: "sent", attempts: 0 }),
    ]);
  });

  it("keeps a running Turn's row to a Watch pending until the Turn ends", async () => {
    await engine.addTestInput("How many Turns?", DESTINATION);
    await advanceStepMissingInput("Three.");
    const [replyRow] = await readOutbox(engine.engineCtx, CONVERSATION_ID);
    const watchRowId = randomUUID();
    await engine.engineCtx.executor
      .db()
      .insert(juniorTurnOutbox)
      .values({
        id: watchRowId,
        conversationId: CONVERSATION_ID,
        turnId,
        eventSeq: replyRow!.eventSeq,
        destination: watchDestination("watch-1"),
        destinationKey: watchDestinationKey("watch-1"),
        state: "pending",
      });
    const watchRow = async () =>
      (await readOutbox(engine.engineCtx, CONVERSATION_ID)).find(
        (row) => row.id === watchRowId,
      );

    await deliverConversation(
      testApp(),
      engine.engineCtx,
      CONVERSATION_ID,
      recording.delivery,
      testApp().config.bot.userName,
      createVercelConversationWorkQueue(testApp()),
    );
    expect(recording.sends()).toEqual([
      { text: "Three.", destination: DESTINATION },
    ]);
    await expect(watchRow()).resolves.toMatchObject({ state: "pending" });

    await engine.advance(stepWith(testApp(), [reply("None failed.")]));
    await deliver();
    await expect(watchRow()).resolves.not.toMatchObject({ state: "pending" });
  });
});
