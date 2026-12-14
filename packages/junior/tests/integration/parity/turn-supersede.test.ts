// Another person's mention during a multi-step Turn ends that Turn, and
// the mention runs as its own Turn, as its author.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { threadPendingMessagesReportSchema } from "@/threads/schema/pending-messages";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type ThreadEvent,
} from "../../fixtures/engine";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
} from "../../fixtures/slack/factories/ids";

const THREAD_TS = "1712345.004100";
const FOLLOW_UP_TS = "1712345.004150";
const OTHER_TS = "1712345.004200";
const OTHER_USER = "U0OTHER";

const userMessageSchema = z.object({
  message: z.string(),
  provenance: z.object({ actor: z.record(z.string(), z.unknown()) }),
});

const toolResultSchema = z.object({ type: z.literal("tool_result") }).loose();

/** The tool result blocks of a prompt's messages, in order. */
function toolResults(messages: readonly { content: unknown }[]) {
  return messages.flatMap((message) =>
    Array.isArray(message.content)
      ? message.content.filter(
          (block) => toolResultSchema.safeParse(block).success,
        )
      : [],
  );
}

/** The Actor of each saved prompt Message whose text has `marker`. */
function promptActors(events: ThreadEvent[], marker: string) {
  return events.flatMap((event) => {
    const parsed = userMessageSchema.safeParse(event.payload);
    return event.type === "user_message" &&
      parsed.success &&
      parsed.data.message.includes(marker)
      ? [parsed.data.provenance.actor]
      : [];
  });
}

describe.each(ENGINES)(
  "Turn supersede on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("turn-lifecycle:other-person-ends-running-turn", () => {
      it("ends the running Turn with no reply and runs the mention as its author", async () => {
        const fixture = await createEngineFixture({ engine });
        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        fixture.model.reply(step, "OTHER-DONE");
        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await step.requested;
        // The author's follow-up joins the running Turn, which never reads
        // it, so it ends unanswered with that Turn.
        await fixture.mention({
          text: "OWN-FOLLOW-UP",
          ts: FOLLOW_UP_TS,
          threadTs: THREAD_TS,
        });
        await fixture.slackEvent({
          type: "app_mention",
          user: OTHER_USER,
          text: `<@${TEST_BOT_USER_ID}> OTHER-ASK`,
          channel: TEST_CHANNEL_ID,
          ts: fixture.slackTs(OTHER_TS),
          event_ts: fixture.slackTs(OTHER_TS),
          thread_ts: fixture.slackTs(THREAD_TS),
        });
        step.release();
        await fixture.drain();
        const queued = threadPendingMessagesReportSchema.parse(
          await (
            await fixture.webRequest(
              `/api/threads/${encodeURIComponent(fixture.conversationId(THREAD_TS))}/queued-messages`,
              { method: "GET" },
            )
          ).json(),
        );

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(
          events
            .filter((event) => event.type === "turn_completed")
            .map((event) => event.payload["outcome"]),
        ).toEqual(["cancelled", "success"]);
        // The first Turn asks the model nothing more after its step.
        const prompts = fixture.model
          .agentPrompts()
          .map((prompt) => messageTexts(prompt).at(-1) ?? "");
        expect(prompts).toHaveLength(2);
        expect(prompts[0]).toContain("check the deploy");
        expect(prompts[1]).toContain(`author_id="${OTHER_USER}"`);
        expect(prompts[1]).toContain("OTHER-ASK");
        expect(promptActors(events, "OTHER-ASK")).toEqual([
          expect.objectContaining({
            platform: "slack",
            userId: OTHER_USER,
            email: "u0other@example.com",
          }),
        ]);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["OTHER-DONE"]);
        expect(queued.messages).toEqual([]);
        // The step's tool call ran before the Turn ended, so the next Turn
        // reads its real result.
        expect(toolResults(fixture.model.agentPrompts()[1]!.messages)).toEqual([
          expect.objectContaining({
            is_error: false,
            content: expect.stringContaining('"unix_ms"'),
          }),
        ]);
      });
    });
  },
);
