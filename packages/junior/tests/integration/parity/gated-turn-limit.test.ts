// A gated Turn, such as an Automation run, past its tool-call limit: its
// answer tools still run, and two failed answer calls end it.
import { describe, expect, it } from "vitest";
import { GATED_TURN_LIMIT_WRAP_UP_MESSAGE } from "@/chat/services/turn-limit";
import { toolResults } from "../../fixtures/agent-teams";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { TEST_CHANNEL_ID } from "../../fixtures/slack/factories/ids";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const call = (name: string, args: Record<string, unknown> = {}) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});
const TIME = call("systemTime");

// A Scheduled automation comes due and its run ends. Returns its id.
async function runToEnd(fixture: Fixture): Promise<string> {
  const automationId = await fixture.scheduledRunDue("Post the weekly digest.");
  await fixture.drain();
  await fixture.heartbeat();
  await fixture.drain();
  return automationId;
}

describe.each(ENGINES)(
  "gated Turn limits on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("model-prompt:gated-answer-past-limit", () => {
      it("names reply and reportBlocked in the wrap-up, and still runs the reply", async () => {
        const fixture = await createEngineFixture({
          engine,
          limits: { maxToolCallsPerTurn: 1 },
        });
        fixture.model.reply(
          TIME,
          TIME,
          call("reply", { text: "The digest so far." }),
        );

        const automationId = await runToEnd(fixture);

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(3);
        expect(toolResults(prompts[2])).toEqual([
          GATED_TURN_LIMIT_WRAP_UP_MESSAGE,
        ]);
        expect(fixture.slackMessages()).toEqual([
          {
            channel: TEST_CHANNEL_ID,
            text: expect.stringMatching(/^The digest so far\./),
          },
        ]);
        expect(await fixture.automationRuns(automationId)).toEqual([
          expect.objectContaining({ status: "completed" }),
        ]);
      });

      it("ends the run without an answer after two failed answer calls past the limit", async () => {
        const fixture = await createEngineFixture({
          engine,
          limits: { maxToolCallsPerTurn: 1 },
        });
        const badReply = call("reply", { text: " " });
        fixture.model.reply(TIME, TIME, badReply, badReply, "Unused.");

        await runToEnd(fixture);

        expect(fixture.model.agentRequests()).toBe(4);
        expect(fixture.slackMessages()).toEqual([]);
      });
    });
  },
);
