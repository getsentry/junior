import { and, eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import { withConversationEventLock } from "@/conversation-events/lock";
import { appendHostEvents, type HostEvent } from "@/core/history/write";
import { juniorConversationEvents } from "@/db/schema";
import { useAppContext } from "../fixtures/app-context";
import { createTurnHarness } from "../fixtures/turn-harness";

const testApp = useAppContext();

const NOTE: HostEvent = {
  type: "host_note",
  schemaVersion: 1,
  payload: { text: "Shown once." },
  idempotencyKey: "note:shown-once",
  createdAtMs: 1_000,
};

describe("appendHostEvents", () => {
  it("stores an event once when the same key is appended again", async () => {
    const harness = await createTurnHarness(testApp());
    onTestFinished(() => harness.close());
    const { turnId } = await harness.send({ text: "Hello" });
    const { executor } = harness.engineCtx;
    const append = async () =>
      await executor.transaction(() =>
        withConversationEventLock(executor, harness.conversationId, () =>
          appendHostEvents(executor, harness.conversationId, turnId, [NOTE]),
        ),
      );

    await append();
    await append();

    const rows = await executor
      .db()
      .select({ payload: juniorConversationEvents.payload })
      .from(juniorConversationEvents)
      .where(
        and(
          eq(juniorConversationEvents.conversationId, harness.conversationId),
          eq(juniorConversationEvents.idempotencyKey, NOTE.idempotencyKey),
        ),
      );
    expect(rows).toEqual([{ payload: NOTE.payload }]);
  });
});
