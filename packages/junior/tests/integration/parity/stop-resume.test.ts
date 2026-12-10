// A person's input after a stop ends it, on each engine: the stopped
// Conversation and its child agents run again, and so do later Events.
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  calls,
  rootResults,
  startAgent,
} from "../../fixtures/agent-teams";
import { heldReply } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const STOP_TS = "1712345.000200";
const AGAIN_TS = "1712345.000300";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const settle = async (fixture: Fixture) => {
  await fixture.drain();
  await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
  await fixture.drain();
};

const conversationPath = (id: string) =>
  `/api/conversations/${encodeURIComponent(id)}`;

async function status(fixture: Fixture, conversationId: string) {
  const response = await fixture.webRequest(
    conversationPath(conversationId),
    {},
  );
  return ((await response.json()) as { status: unknown }).status;
}

describe.each(ENGINES)(
  "a person's input after a stop on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("turn-lifecycle:person-input-ends-stop", () => {
      it("runs the person's next message and a later timer in a stopped thread", async () => {
        const fixture = await createEngineFixture({ engine });
        const first = heldReply("FIRST-DONE");
        fixture.model.reply(first, "AGAIN-DONE", "TIMER-DONE");
        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await first.requested;
        // The stop aborts the held model request.
        await fixture.stopButton({ eventTs: STOP_TS, threadTs: THREAD_TS });
        await fixture.drain();

        await fixture.mention({
          text: "check it again",
          ts: AGAIN_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        await fixture.timerFires({
          conversationId: fixture.conversationId(THREAD_TS),
          intent: "TIMER-AFTER",
        });
        await settle(fixture);

        expect(fixture.model.agentRequests()).toBe(3);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(
          expect.arrayContaining(["AGAIN-DONE", "TIMER-DONE"]),
        );
        expect(fixture.slackPosts(THREAD_TS)).not.toContain("FIRST-DONE");
      });

      it("ends the stop of the root's child agents too", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn("TASK-CHILD", "CHILD-DONE", ...SPARE_STEPS);
        fixture.model.reply(
          calls(startAgent({ task: "TASK-CHILD." })),
          "Started.",
          ...SPARE_STEPS,
        );
        const rootId = await fixture.webMessage({ text: PERSON_TEXT });
        await settle(fixture);
        const childId = JSON.parse(
          rootResults(fixture.model.agentPrompts(), 1)[0]!,
        ).conversation_id as string;
        await fixture.webRequest(`${conversationPath(rootId)}/stop`, {
          method: "POST",
        });
        await settle(fixture);
        const stopped = await status(fixture, childId);

        await fixture.webMessage({
          text: "PERSON-AGAIN",
          conversationId: rootId,
        });
        await settle(fixture);

        expect(stopped).toBe("stopped");
        expect(await status(fixture, childId)).not.toBe("stopped");
      });
    });
  },
);
