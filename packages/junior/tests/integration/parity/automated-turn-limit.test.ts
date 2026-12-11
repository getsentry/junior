// The automated-Turn limit: automated Turns in a row with no person Turn
// hold the Conversation's Events, with one notice, until a person writes.
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
  type Engine,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000400";
const MAX_TURNS = 2;
const NOTICE =
  `I paused automatic updates after ${MAX_TURNS} automated turns without a new message from you. ` +
  `Turns with no reply also count. ` +
  `Send a message or @mention me in this thread to continue.`;

const limitNotices = (events: ConversationEvent[]) =>
  events.filter((event) => event.payload["name"] === "automated_turn_limit");

/** A Conversation whose Events have reached the limit. */
async function reachLimit(engine: Engine) {
  const fixture = await createEngineFixture({
    engine,
    limits: { automatedTurnLimit: { maxTurns: MAX_TURNS } },
  });
  const timerFires = async (intent: string) => {
    await fixture.timerFires({
      conversationId: fixture.conversationId(THREAD_TS),
      intent,
    });
    await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
    await fixture.drain();
  };
  fixture.model.reply("Watching the deploy.");
  await fixture.mention({ text: "watch the deploy", ts: THREAD_TS });
  await fixture.drain();
  fixture.model.reply("Still running.", "Finished.");
  await timerFires("Check the deploy.");
  await timerFires("Check it again.");
  return { fixture, timerFires };
}

describe.each(ENGINES)(
  "Automated-Turn limit on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("turn-lifecycle:automated-turn-limit-stop", () => {
      it("holds the next Event after the limit, with one notice", async () => {
        const { fixture, timerFires } = await reachLimit(engine);

        await timerFires("Check it once more.");

        expect(fixture.model.agentRequests()).toBe(3);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "Watching the deploy.",
          "Still running.",
          "Finished.",
          NOTICE,
        ]);
        expect(
          limitNotices(await fixture.events(fixture.conversationId(THREAD_TS))),
        ).toHaveLength(1);
      });

      it("counts an Event Turn whose model run failed, as main counts its returned run", async () => {
        const fixture = await createEngineFixture({
          engine,
          limits: { automatedTurnLimit: { maxTurns: MAX_TURNS } },
        });
        fixture.model.reply("Watching the deploy.");
        await fixture.mention({ text: "watch the deploy", ts: THREAD_TS });
        await fixture.drain();
        fixture.model.reply(
          { text: "", error: { status: 400, message: "Invalid request" } },
          "Finished.",
        );
        for (const intent of ["Check the deploy.", "Check it again."]) {
          await fixture.timerFires({
            conversationId: fixture.conversationId(THREAD_TS),
            intent,
          });
          await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
          await fixture.drain();
        }

        expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(NOTICE);
      });
    });

    describe("turn-lifecycle:automated-turn-limit-reset", () => {
      it("ends the hold on a person's message, which reads the held Event and resets the count", async () => {
        const { fixture, timerFires } = await reachLimit(engine);
        await timerFires("Check it once more.");

        fixture.model.reply("It finished an hour ago.", "No change.");
        await fixture.mention({
          text: "is it done?",
          ts: "1712345.000500",
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        await timerFires("Check after the reset.");

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(5);
        expect(messageTexts(prompts[3]!).join("\n")).toContain(
          "Check it once more.",
        );
        expect(fixture.slackPosts(THREAD_TS).slice(4)).toEqual([
          "It finished an hour ago.",
          "No change.",
        ]);
      });
    });

    // Intended difference: core keeps held input as Conversation notes, each
    // cut at the note limit, as getsentry/junior#4554 does for main. Main
    // gives the next Turn all of it as Turn input.
    describe("turn-lifecycle:held-input-bounded-as-notes", () => {
      it("gives the next Turn a held Event in full on main, and as a note cut at its limit on core", async () => {
        const { fixture, timerFires } = await reachLimit(engine);
        await timerFires(`Check the rollout. ${"step ".repeat(120)}LAST-STEP`);

        fixture.model.reply("It rolled out.");
        await fixture.mention({
          text: "how did it go?",
          ts: "1712345.000500",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const prompt = messageTexts(fixture.model.agentPrompts()[3]!).join(
          "\n",
        );
        expect(prompt).toContain("Check the rollout.");
        expect(prompt.includes("LAST-STEP")).toBe(engine === "main");
        expect(prompt.includes("Automatic updates were paused")).toBe(
          engine === "core",
        );
      });
    });
  },
);
