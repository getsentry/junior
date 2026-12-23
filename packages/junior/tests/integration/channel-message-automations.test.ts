import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import type { AgentStep } from "../fixtures/ai-gateway";
import { createEngineFixture } from "../fixtures/engine";
import { usersInfoOk } from "../fixtures/slack/factories/api";
import { TEST_CHANNEL_ID } from "../fixtures/slack/factories/ids";
import { mswServer } from "../msw/server";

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

describe("Channel-message Automations", { timeout: 60_000 }, () => {
  describe("product-features:auto-channel-message-runs", () => {
    it("runs for a new top-level message in its channel and replies in its thread", async () => {
      const fixture = await createEngineFixture();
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

    it("does not run for a workspace member outside the allowed domains", async () => {
      mswServer.use(
        http.all("https://slack.com/api/users.info", async ({ request }) =>
          HttpResponse.json(
            usersInfoOk(
              `${request.url} ${await request.text()}`.includes("U0GUEST")
                ? { userId: "U0GUEST", email: "guest@elsewhere.test" }
                : {},
            ),
          ),
        ),
      );
      const fixture = await createEngineFixture({
        allowedDomains: ["example.com"],
      });
      fixture.model.reply(createTriage, "Created.");
      await fixture.mention({ text: "triage questions here", ts: "setup" });
      await fixture.drain();
      const question = (user: string, ts: string) =>
        fixture.slackEvent({
          type: "message",
          channel_type: "channel",
          channel: TEST_CHANNEL_ID,
          user,
          text: "How do I connect the Jira integration?",
          ts: fixture.slackTs(ts),
          event_ts: fixture.slackTs(ts),
        });

      await question("U0GUEST", "guest");
      await fixture.drain();
      const requestsBefore = fixture.model.agentRequests();
      fixture.model.reply(ANSWER);
      await question("U0TEST", "employee");
      await fixture.drain();

      expect(requestsBefore).toBe(2);
      expect(fixture.slackPosts("employee")).toHaveLength(1);
    });
  });
});
