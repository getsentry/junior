// A deploy that flips `JUNIOR_TURN_ENGINE` leaves the old engine's work
// running, since queue sends stay on the deployment that sent them. The
// Conversation's next input goes to the new engine, which waits until the
// old engine's Turn ends.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { useLogRecords } from "../../fixtures/logging";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { juniorConversationEvents, juniorTurns } from "@/db/schema";
import {
  calls,
  messageAgent,
  PERSON_TEXT,
  promptWith,
  startAgent,
} from "../../fixtures/agent-teams";
import { useAppContext } from "../../fixtures/app-context";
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

const testApp = useAppContext();

/** Each Turn that started, and the engine that ran it: core's have a row. */
async function startedTurns() {
  const db = testApp().sql.db();
  const started = (
    await db
      .select({ payload: juniorConversationEvents.payload })
      .from(juniorConversationEvents)
      .where(eq(juniorConversationEvents.type, "turn_started"))
  ).map(({ payload }) => String(payload["turnId"]));
  const core = new Set(
    (await db.select({ id: juniorTurns.id }).from(juniorTurns)).map(
      ({ id }) => id,
    ),
  );
  return started.map((turnId) => ({
    turnId,
    engine: core.has(turnId) ? "core" : "main",
  }));
}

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

    describe("agent-teams:team-across-flip", () => {
      it("sends a team's new tasks, messages and results to the new engine, and starts no old-engine Turn", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        const rootStep = heldReply(
          calls(
            messageAgent("first", "MORE-FIRST."),
            startAgent({ task: "TASK-SECOND.", name: "second" }),
          ),
        );
        const firstStep = heldReply("FIRST-DONE");
        fixture.model.replyIn(
          PERSON_TEXT,
          calls(startAgent({ task: "TASK-FIRST.", name: "first" })),
          rootStep.step,
          "Started.",
          ...Array(6).fill("Noted."),
        );
        fixture.model.replyIn("TASK-FIRST", firstStep.step, "FIRST-AGAIN");
        fixture.model.replyIn("TASK-SECOND", "SECOND-DONE");
        await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
        await Promise.all([rootStep.requested, firstStep.requested]);

        fixture.flipEngine();
        const before = await startedTurns();
        rootStep.release();
        firstStep.release();
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(promptWith(prompts, "MORE-FIRST")).toBeDefined();
        expect(
          promptWith(prompts, "SECOND-DONE\n</agent-result>"),
        ).toBeDefined();
        const after = (await startedTurns()).filter(
          (turn) => !before.some((each) => each.turnId === turn.turnId),
        );
        // The first child's message Turn, the second child's Turn, and the
        // root's Turns for their results.
        expect(after.length).toBeGreaterThanOrEqual(3);
        const newEngine = engine === "core" ? "main" : "core";
        expect(after.map((turn) => turn.engine)).toEqual(
          after.map(() => newEngine),
        );
      });
    });
  },
);
