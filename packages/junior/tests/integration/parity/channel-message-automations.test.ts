// A channel-message Automation on each engine: a Turn creates it in the
// channel, and each new top-level message there runs it, with the reply in
// that message's thread. Thread replies, bot posts, and other channels do
// not run it.
import { describe, expect, it } from "vitest";
import type { AgentStep } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { TEST_CHANNEL_ID } from "../../fixtures/slack/factories/ids";

const createTriage: AgentStep = {
  text: "",
  toolCalls: [
    {
      name: "executeTool",
      arguments: {
        tool_name: "createAutomation",
        arguments: {
          instruction: "Answer the question in the message.",
          title: "Triage questions",
          outcomes: [
            { action: "send_message", destination: "current_conversation" },
          ],
          trigger: {
            type: "event",
            namespace: "slack",
            label: "New messages in this channel",
            events: ["message.posted"],
          },
        },
      },
    },
  ],
};

const ANSWER: AgentStep = {
  text: "",
  toolCalls: [{ name: "reply", arguments: { text: "Use the Jira app." } }],
};

describe.each(ENGINES)(
  "Channel-message Automations on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("product-features:auto-channel-message-runs", () => {
      it("runs for a new top-level message in its channel and replies in its thread", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(createTriage, "Created.");
        await fixture.mention({ text: "triage questions here", ts: "setup" });
        await fixture.drain();
        const message = (args: {
          ts: string;
          threadTs?: string;
          botId?: string;
        }) =>
          fixture.slackEvent({
            type: "message",
            channel_type: "channel",
            channel: TEST_CHANNEL_ID,
            user: "U0ASKER",
            text: "How do I connect the Jira integration?",
            ts: fixture.slackTs(args.ts),
            event_ts: fixture.slackTs(args.ts),
            ...(args.threadTs
              ? { thread_ts: fixture.slackTs(args.threadTs) }
              : undefined),
            ...(args.botId ? { bot_id: args.botId } : undefined),
          });

        // A thread reply, a bot's post, and a message in another channel
        // do not run it, since its match names none of them.
        await message({ ts: "reply", threadTs: "setup" });
        await message({ ts: "bot-post", botId: "B0OTHER" });
        await fixture.slackEvent({
          type: "message",
          channel_type: "channel",
          channel: "C0OTHER",
          user: "U0ASKER",
          text: "How do I connect the Jira integration?",
          ts: fixture.slackTs("elsewhere"),
          event_ts: fixture.slackTs("elsewhere"),
        });
        await fixture.drain();
        const requestsBefore = fixture.model.agentRequests();
        fixture.model.reply(ANSWER);
        await message({ ts: "question" });
        await fixture.drain();

        expect(requestsBefore).toBe(2);
        expect(fixture.slackPosts("question")).toEqual([
          expect.stringMatching(/^Use the Jira app\./),
        ]);
      });
    });
  },
);
