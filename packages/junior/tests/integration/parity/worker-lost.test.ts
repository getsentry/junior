// A Slack Turn whose worker dies, on each engine: a new worker resumes it
// from its last save, a Turn whose workers keep dying fails once with one
// failure notice, and a stalled worker that comes back changes neither.
import { describe, expect, it } from "vitest";
import {
  heldReply,
  LOST_WORKER,
  messageTexts,
} from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
// Past both engines' worker leases, so the heartbeat takes the work over.
const WORKER_LEASE_GONE_SECONDS = 601;

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

/** Lets each dead worker's lease end, `tries` times, as the heartbeat runs. */
async function outliveWorkers(fixture: Fixture, tries: number) {
  for (let attempt = 0; attempt < tries; attempt++) {
    await fixture.advanceTime(WORKER_LEASE_GONE_SECONDS);
    await fixture.heartbeat();
    await fixture.drain();
  }
}

async function turnEvents(fixture: Fixture, type: string) {
  return (await fixture.events(fixture.conversationId(THREAD_TS))).filter(
    (event) => event.type === type,
  );
}

describe.each(ENGINES)("A lost worker on %s", { timeout: 60_000 }, (engine) => {
  describe("turn-lifecycle:worker-killed-resumes-once", () => {
    describe("delivery:reply-one-per-message", () => {
      it("resumes the Turn in a new worker and posts one reply", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(LOST_WORKER, "The deploy finished.");
        await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
        await fixture.drain();
        await outliveWorkers(fixture, 1);

        expect(fixture.slackPosts(THREAD_TS)).toEqual(["The deploy finished."]);
        expect(await turnEvents(fixture, "turn_completed")).toHaveLength(1);
        expect(await turnEvents(fixture, "turn_failed")).toEqual([]);
      });
    });

    describe("model-prompt:prompt-not-duplicated-on-redelivery", () => {
      it("gives the resumed request the person's message once", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(LOST_WORKER, "The deploy finished.");
        await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
        await fixture.drain();
        await outliveWorkers(fixture, 1);

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(2);
        for (const prompt of prompts) {
          expect(
            messageTexts(prompt).filter((text) =>
              text.includes("is the deploy done?"),
            ),
          ).toHaveLength(1);
        }
      });
    });
  });

  describe("turn-lifecycle:worker-killed-twice-fails-once", () => {
    it("fails the Turn once with one failure notice when its workers keep dying", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(...Array(8).fill(LOST_WORKER));
      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();
      await outliveWorkers(fixture, 7);

      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        expect.stringMatching(/^I ran into an internal error/),
      ]);
      expect(await turnEvents(fixture, "turn_failed")).toHaveLength(1);
      expect(await turnEvents(fixture, "turn_completed")).toEqual([]);
    });
  });

  describe("turn-lifecycle:stalled-worker-returns", () => {
    it("posts one reply when a stalled worker comes back after recovery finished the Turn", async () => {
      const fixture = await createEngineFixture({ engine });
      const stalled = heldReply({ text: "STALE-ANSWER", lostWorker: true });
      fixture.model.reply(stalled, "The deploy finished.");
      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();
      await outliveWorkers(fixture, 1);
      stalled.release();
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual(["The deploy finished."]);
      expect(await turnEvents(fixture, "turn_completed")).toHaveLength(1);
      expect(await turnEvents(fixture, "turn_failed")).toEqual([]);
    });

    it("keeps a failed Turn failed when its stalled worker comes back", async () => {
      const fixture = await createEngineFixture({ engine });
      const stalled = heldReply({ text: "STALE-ANSWER", lostWorker: true });
      fixture.model.reply(stalled, ...Array(7).fill(LOST_WORKER));
      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();
      await outliveWorkers(fixture, 7);
      stalled.release();
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        expect.stringMatching(/^I ran into an internal error/),
      ]);
      expect(await turnEvents(fixture, "turn_failed")).toHaveLength(1);
      expect(await turnEvents(fixture, "turn_completed")).toEqual([]);
    });
  });
});
