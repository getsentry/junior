// A Watch Event's Turn on the core Turn engine, from the timer heartbeat to
// the reply's send. Only the model and the reply's Delivery are fakes.
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import { EVENT_WAIT_MS } from "@/chat/events/notification";
import { createTimerWatch } from "@/chat/events/store";
import { runTimerWatchHeartbeat } from "@/chat/events/timers";
import { juniorTurnInbox } from "@/db/schema";
import { turnInputPayloadSchema } from "@/turn-steps/input-payload";
import { setModelReplies } from "../fixtures/ai-emulator";
import { patchConfig } from "../fixtures/config";
import { createConversationWorkQueueTestAdapter } from "../fixtures/conversation-work";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  ACTOR,
  createTurnHarness,
  type TurnHarness,
} from "../fixtures/turn-harness";

// Fires a timer Watch that ACTOR set on the harness's Conversation, then runs
// its Turn once the Event batching window ends. Placement reads the window
// on the database clock, so the Event arrives a window earlier.
async function fireTimer(harness: TurnHarness, intent: string) {
  patchConfig({ turnEngine: "core" });
  await createTimerWatch({
    conversationId: harness.conversationId,
    creator: { actor: ACTOR },
    toolCallId: randomUUID(),
    afterMs: 0,
    intent,
  });
  await harness.withAppQueue(() =>
    runTimerWatchHeartbeat({
      nowMs: Date.now(),
      queue: createConversationWorkQueueTestAdapter(),
    }),
  );
  await harness.engineCtx.executor
    .db()
    .update(juniorTurnInbox)
    .set({
      createdAt: sql`${juniorTurnInbox.createdAt} - ${EVENT_WAIT_MS / 1000}::integer * interval '1 second'`,
    })
    .where(eq(juniorTurnInbox.conversationId, harness.conversationId));
  await harness.advanceTime(EVENT_WAIT_MS / 1000);
  await harness.runUntilIdle();
}

describe("a Watch Event's Turn on core", () => {
  it("posts its reply to the Conversation's Slack thread", async () => {
    const harness = await createTurnHarness();
    onTestFinished(() => harness.close());
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "The digest is ready." }),
    ]);

    await fireTimer(harness, "Send the digest.");

    const { teamId, channelId, threadTs } = harness.location;
    expect(harness.sends()).toEqual([
      {
        text: "The digest is ready.",
        destination: { platform: "slack", teamId, channelId, threadTs },
      },
    ]);
  });

  it("stores who set the Watch and the Event's task on its input", async () => {
    const harness = await createTurnHarness();
    onTestFinished(() => harness.close());
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);

    await fireTimer(harness, "Send the digest.");

    const rows = await harness.engineCtx.executor
      .db()
      .select({ payload: juniorTurnInbox.payload })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.conversationId, harness.conversationId));
    expect(
      rows.map((row) => turnInputPayloadSchema.parse(row.payload).watch),
    ).toEqual([
      {
        creator: { actor: ACTOR },
        task: expect.objectContaining({ instructions: "Send the digest." }),
      },
    ]);
  });
});
