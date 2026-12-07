// "Continue here" on a link preview moves a public dashboard Conversation
// into the link's thread. While a Turn runs, the move waits for it to end.
import { describe, expect, it } from "vitest";
import { acceptedConversationMessageSchema } from "@/api/schema";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { heldReply } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import {
  TEST_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";

const DASHBOARD = "https://junior.example.com";
const SHARED_TS = "1712345.009500";

describe.each(ENGINES)(
  "Slack Continue here on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("intake:slack-continue-here", () => {
      it("moves the Conversation into the thread when its running Turn ends", async () => {
        const fixture = await createEngineFixture({
          engine,
          dashboardUrl: DASHBOARD,
        });
        const step = heldReply("WEB-DONE");
        fixture.model.reply(step);
        const { conversationId } = acceptedConversationMessageSchema.parse(
          await (
            await fixture.webRequest("/api/conversations", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                idempotencyKey: "continue-here",
                message: "Draft the rollout plan.",
                visibility: "public",
              }),
            })
          ).json(),
        );
        await step.requested;
        await fixture.linkSlackUser();
        const url = `${DASHBOARD}/conversations/${encodeURIComponent(conversationId)}`;
        await fixture.settleNewWork(() =>
          fixture.slackEvent({
            type: "link_shared",
            channel: TEST_CHANNEL_ID,
            user: TEST_USER_ID,
            message_ts: fixture.slackTs(SHARED_TS),
            unfurl_id: `${TEST_CHANNEL_ID}.${fixture.slackTs(SHARED_TS)}.abc`,
            source: "conversations_history",
            links: [{ domain: "junior.example.com", url }],
          }),
        );

        await fixture.settleNewWork(() =>
          fixture.pressUnfurlButton({ actionId: "junior_continue_here", url }),
        );
        expect(
          slackApiOutbox
            .calls("chat.postEphemeral")
            .map((call) => call.params["text"]),
        ).toEqual([
          "This conversation moves here when the current reply finishes.",
        ]);
        const moved = () =>
          slackApiOutbox
            .messages()
            .filter((call) =>
              String(call.params["text"]).includes(
                "moved this conversation here from the dashboard",
              ),
            )
            .map((call) => call.params["thread_ts"]);
        expect(moved()).toEqual([]);

        step.release();
        await fixture.drain();

        expect(moved()).toEqual([fixture.slackTs(SHARED_TS)]);
        // The preview drops the button and links the thread.
        expect(
          JSON.stringify(slackApiOutbox.calls("chat.unfurl").at(-1)?.params),
        ).toContain("Continues in");
      });
    });

    describe("delivery:event-turn-reply-to-location", () => {
      it("posts a waiting Event's reply in the thread that the Conversation moved to", async () => {
        const fixture = await createEngineFixture({
          engine,
          dashboardUrl: DASHBOARD,
        });
        fixture.model.reply("WEB-DONE", "TIMER-DONE");
        const { conversationId } = acceptedConversationMessageSchema.parse(
          await (
            await fixture.webRequest("/api/conversations", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                idempotencyKey: "continue-here-event",
                message: "Check the deploy later.",
                visibility: "public",
              }),
            })
          ).json(),
        );
        await fixture.drain();
        // The timer's Event waits out its batching window.
        await fixture.timerFires({ conversationId, intent: "TIMER-CHECK" });
        await fixture.linkSlackUser();
        const url = `${DASHBOARD}/conversations/${encodeURIComponent(conversationId)}`;
        await fixture.settleNewWork(() =>
          fixture.slackEvent({
            type: "link_shared",
            channel: TEST_CHANNEL_ID,
            user: TEST_USER_ID,
            message_ts: fixture.slackTs(SHARED_TS),
            unfurl_id: `${TEST_CHANNEL_ID}.${fixture.slackTs(SHARED_TS)}.abc`,
            source: "conversations_history",
            links: [{ domain: "junior.example.com", url }],
          }),
        );
        await fixture.settleNewWork(() =>
          fixture.pressUnfurlButton({ actionId: "junior_continue_here", url }),
        );

        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(2);
        // The move notice, then the Event Turn's reply.
        const posts = fixture.slackPosts(SHARED_TS);
        expect(posts).toHaveLength(2);
        expect(posts[1]).toBe("TIMER-DONE");
      });
    });
  },
);
