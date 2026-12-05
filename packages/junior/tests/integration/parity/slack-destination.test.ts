// A Slack thread's input must keep the Conversation's Destination: input
// for the same channel and thread from another workspace is rejected.
import { describe, expect, it } from "vitest";
import { coreGap, createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";
import { createSlackWebhookTestClient } from "../../fixtures/slack/webhook-client";

const THREAD_TS = "1712345.005100";
const OTHER_TEAM_TS = "1712345.005200";
const LATER_TS = "1712345.005300";
// Another workspace that sees the same channel, as in an org-wide install.
const OTHER_TEAM_ID = "T0OTHERTEAM";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

/**
 * A member of `OTHER_TEAM_ID` mentions Junior in the thread, and Slack sends
 * the event with that workspace as its team. Returns the webhook response.
 */
async function otherTeamMention(fixture: Fixture, text: string) {
  const ts = fixture.slackTs(OTHER_TEAM_TS);
  const signed = createSlackWebhookTestClient({
    signingSecret: process.env["SLACK_SIGNING_SECRET"] ?? "",
  }).event({
    token: "test-token",
    team_id: OTHER_TEAM_ID,
    api_app_id: "A_TEST",
    type: "event_callback",
    event_id: "EvOTHERTEAM1",
    event_time: Math.floor(Date.now() / 1000),
    event: {
      type: "app_mention",
      user: TEST_USER_ID,
      user_team: OTHER_TEAM_ID,
      text: `<@${TEST_BOT_USER_ID}> ${text}`,
      channel: TEST_CHANNEL_ID,
      ts,
      event_ts: ts,
      thread_ts: fixture.slackTs(THREAD_TS),
    },
  });
  return await fixture.request(signed.url, {
    method: "POST",
    headers: signed.headers,
    body: await signed.text(),
  });
}

describe.each(ENGINES)(
  "Slack Destination on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("turn-lifecycle:destination-mismatch-rejected", () => {
      it(
        "rejects a mention for the thread from another workspace and runs on",
        coreGap(engine),
        async () => {
          const fixture = await createEngineFixture({ engine });
          fixture.model.reply("FIRST", "LATER");
          await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
          await fixture.drain();

          // Slack retries a failed delivery, so nothing is lost.
          const response = await otherTeamMention(fixture, "OTHER-TEAM");
          await fixture.drain();
          await fixture.mention({
            text: "and the logs",
            ts: LATER_TS,
            threadTs: THREAD_TS,
          });
          await fixture.drain();

          expect(response.status).toBe(503);
          const events = await fixture.events(
            fixture.conversationId(THREAD_TS),
          );
          expect(
            events.filter(
              (event) =>
                event.type === "message" &&
                event.payload["text"] === "OTHER-TEAM",
            ),
          ).toEqual([]);
          expect(events.map((event) => event.type)).not.toContain(
            "turn_failed",
          );
          expect(fixture.model.agentRequests()).toBe(2);
          expect(fixture.slackPosts(THREAD_TS)).toEqual(["FIRST", "LATER"]);
        },
      );
    });
  },
);
