import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mockGuardianModel } from "../../fixtures/guardian-model";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../../fixtures/slack/factories/ids";
import {
  getCapturedSlackApiCalls,
  queueSlackApiError,
} from "../../msw/handlers/slack-api";

const CODE_CHANNEL = "C0CODE001";
const ROOT_TS = "1712345.000100";
const TASK = "TASK-FLAKY: repair the deploy check in getsentry/junior.";

const openCodeChannel = {
  text: "",
  toolCalls: [
    {
      name: "openCodeChannel",
      arguments: { title: "flaky-deploy-check", task: TASK },
    },
  ],
};

const codeChannelPosts = () =>
  slackApiOutbox
    .messages()
    .filter((call) => call.params["channel"] === CODE_CHANNEL)
    .map((call) => ({
      text: String(call.params["text"]),
      threadTs: call.params["thread_ts"],
    }));

describe.each(ENGINES)(
  "Slack code channels on %s",
  { timeout: 120_000 },
  (engine) => {
    it("moves work to a code channel and answers there at the top level", async () => {
      mockGuardianModel(["allow"]);
      const fixture = await createEngineFixture({
        engine,
        experimental: { "code-channels": true },
      });
      fixture.model.replyIn("fix the flaky check", openCodeChannel, "Moved.");
      fixture.model.replyIn("TASK-FLAKY", "Looking into it here.");
      fixture.model.replyIn("also check the retry", "Pushed the fix.");

      await fixture.mention({ text: "fix the flaky check", ts: ROOT_TS });
      await fixture.drain();
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      expect(
        getCapturedSlackApiCalls("agents.conversations.create")[0]?.params,
      ).toMatchObject({
        name: "flaky-deploy-check",
        origin_message_ts: fixture.slackTs(ROOT_TS),
        session_id: expect.stringMatching(/^code-channel:/),
      });

      const ts = fixture.slackTs("1712345.000300");
      await fixture.slackEvent({
        type: "message",
        channel: CODE_CHANNEL,
        channel_type: "channel",
        user: TEST_USER_ID,
        text: "also check the retry",
        ts,
        event_ts: ts,
      });
      await fixture.drain();

      expect(codeChannelPosts()).toEqual([
        {
          text: expect.stringContaining("Looking into it here."),
          threadTs: undefined,
        },
        {
          text: expect.stringContaining("Pushed the fix."),
          threadTs: undefined,
        },
      ]);
    });

    it("keeps the work in place when Slack refuses the code channel", async () => {
      mockGuardianModel(["allow"]);
      queueSlackApiError("agents.conversations.create", {
        error: "feature_disabled",
      });
      const fixture = await createEngineFixture({
        engine,
        experimental: { "code-channels": true },
      });
      fixture.model.replyIn(
        "fix the flaky check",
        openCodeChannel,
        "Working on it here.",
      );

      await fixture.mention({ text: "fix the flaky check", ts: ROOT_TS });
      await fixture.drain();

      expect(
        getCapturedSlackApiCalls("agents.conversations.create"),
      ).toHaveLength(1);
      expect(fixture.slackPosts(ROOT_TS)).toEqual([
        expect.stringContaining("Working on it here."),
      ]);
      expect(codeChannelPosts()).toEqual([]);
    });
  },
);
