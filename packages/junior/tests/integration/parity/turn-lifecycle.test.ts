import { describe, expect, it } from "vitest";
import {
  coreGap,
  createEngineFixture,
  ENGINES,
  slackConversationId,
  type ConversationEvent,
  type Engine,
} from "../../fixtures/engine";
import { heldReply } from "../../fixtures/ai-gateway";

const THREAD_TS = "1712345.000100";
const CONVERSATION_ID = slackConversationId(THREAD_TS);
const REPLY = "Here is the deploy status.";

const turnOutcomes = (events: ConversationEvent[]) =>
  events
    .filter((event) => event.type === "turn_completed")
    .map((event) => event.payload["outcome"]);

/** Start a Turn whose model reply waits until the Turn stops. */
async function startRunningTurn(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  const reply = heldReply(REPLY);
  fixture.model.reply(reply);
  await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
  await reply.requested;
  return fixture;
}

describe.each(ENGINES)(
  "Turn lifecycle on %s",
  { timeout: 30_000 },
  (engine) => {
    describe("turn-lifecycle:slack-stop-ends-running-turn", () => {
      // Known core gap: a bare `stop` in the thread of a running first Turn
      // stops nothing on core. Main subscribes the thread when its Slack
      // Turn starts; a core Turn does not run that code.
      it("ends the Turn with no reply on `stop`", coreGap(engine), async () => {
        const fixture = await startRunningTurn(engine);

        await fixture.threadMessage({
          text: "stop",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).not.toContain(REPLY);
        expect(turnOutcomes(await fixture.events(CONVERSATION_ID))).toEqual([
          "cancelled",
        ]);
      });

      it("ends the Turn with no reply on the stop button", async () => {
        const fixture = await startRunningTurn(engine);

        await fixture.stopButton({
          eventTs: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).not.toContain(REPLY);
        expect(turnOutcomes(await fixture.events(CONVERSATION_ID))).toEqual([
          "cancelled",
        ]);
      });
    });

    describe("turn-lifecycle:slack-batch-same-owner", () => {
      it("answers a person's inputs that wait together in one Turn", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("The deploy and the logs look fine.");

        await fixture.together(async () => {
          await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
          await fixture.mention({
            text: "and the logs",
            ts: "1712345.000200",
            threadTs: THREAD_TS,
          });
        });
        await fixture.drain();

        const turns = (await fixture.events(CONVERSATION_ID)).filter(
          (event) => event.type === "turn_started",
        );
        expect(turns).toHaveLength(1);
        expect(turns[0]?.payload["inputMessageIds"]).toHaveLength(2);
        expect(fixture.model.agentRequests()).toBe(1);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "The deploy and the logs look fine.",
        ]);
      });
    });
  },
);
