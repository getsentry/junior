import { and, eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import { withThreadEventLock } from "@/thread-events/lock";
import { appendHostEvents, type HostEvent } from "@/core/history/write";
import { juniorThreadEvents } from "@/db/schema";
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
        withThreadEventLock(executor, harness.conversationId, () =>
          appendHostEvents(executor, harness.conversationId, turnId, [NOTE]),
        ),
      );

    await append();
    await append();

    const rows = await executor
      .db()
      .select({ payload: juniorThreadEvents.payload })
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.conversationId, harness.conversationId),
          eq(juniorThreadEvents.idempotencyKey, NOTE.idempotencyKey),
        ),
      );
    expect(rows).toEqual([{ payload: NOTE.payload }]);
  });
});
