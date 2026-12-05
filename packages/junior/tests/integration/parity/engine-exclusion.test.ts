// A deploy that flips `JUNIOR_TURN_ENGINE` leaves the old engine's work
// running, since queue sends stay on the deployment that sent them. The
// Conversation's next input goes to the new engine, which waits until the
// old engine's Turn ends.
import { describe, expect, it } from "vitest";
import { useLogRecords } from "../../fixtures/logging";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const records = useLogRecords();

// The new engine's warning that it waits on the old one.
const WAIT_WARNINGS = {
  main: { eventName: "turn.placement.held_for_main", engine: "core" },
  core: { eventName: "conversation.work.nudge.deferred", engine: "main" },
};

const THREAD_TS = "1712345.009100";
const NEXT_TS = "1712345.009200";

describe.each(ENGINES)(
  "one engine per Conversation when the deploy flips from %s",
  { timeout: 60_000 },
  (engine) => {
    describe("turn-lifecycle:engine-exclusive-across-flip", () => {
      it("starts the new engine's Turn only after the old engine's Turn ends", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        const first = heldReply("OLD-DONE");
        fixture.model.reply(first, "NEW-DONE");
        await fixture.mention({ text: "OLD-ASK", ts: THREAD_TS });
        await first.requested;

        fixture.flipEngine();
        await fixture.settleNewWork(() =>
          fixture.mention({
            text: "NEW-ASK",
            ts: NEXT_TS,
            threadTs: THREAD_TS,
          }),
        );
        // The new engine saw the input and started nothing.
        expect(fixture.model.agentRequests()).toBe(1);
        const waited = WAIT_WARNINGS[engine];
        expect(
          records.filter((record) => record.eventName === waited.eventName),
        ).toContainEqual(
          expect.objectContaining({
            level: "warn",
            attributes: expect.objectContaining({
              "app.turn.engine": waited.engine,
            }),
          }),
        );

        first.release();
        await fixture.drain();

        const prompts = fixture.model.agentPrompts().map(messageTexts);
        expect(
          prompts.map((texts) => [
            texts.some((text) => text.includes("OLD-ASK")),
            texts.some((text) => text.includes("NEW-ASK")),
          ]),
        ).toEqual([
          [true, false],
          [true, true],
        ]);
        const lifecycle = (
          await fixture.events(fixture.conversationId(THREAD_TS))
        )
          .map((event) => event.type)
          .filter(
            (type) => type === "turn_started" || type === "turn_completed",
          );
        expect(lifecycle).toEqual([
          "turn_started",
          "turn_completed",
          "turn_started",
          "turn_completed",
        ]);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["OLD-DONE", "NEW-DONE"]);
      });
    });
  },
);
