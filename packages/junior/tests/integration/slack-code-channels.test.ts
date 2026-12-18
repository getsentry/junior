import { describe, expect, it } from "vitest";
import { githubPlugin } from "@sentry/junior-github";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { createEngineFixture } from "../fixtures/engine";
import { mockGuardianModel } from "../fixtures/guardian-model";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { threadsInfoOk } from "../fixtures/slack/factories/api";
import {
  TEST_BOT_USER_ID,
  TEST_USER_ID,
} from "../fixtures/slack/factories/ids";
import {
  getCapturedSlackApiCalls,
  queueSlackApiError,
  queueSlackApiResponse,
} from "../msw/handlers/slack-api";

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

const codeChannelMessage = async (
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  text: string,
  ts: string,
  threadTs?: string,
) => {
  const slackTs = fixture.slackTs(ts);
  await fixture.slackEvent({
    type: "message",
    channel: CODE_CHANNEL,
    channel_type: "channel",
    user: TEST_USER_ID,
    text,
    ts: slackTs,
    event_ts: slackTs,
    ...(threadTs ? { thread_ts: fixture.slackTs(threadTs) } : undefined),
  });
  await fixture.drain();
};

const codeChannelCalls = (
  method: Parameters<typeof getCapturedSlackApiCalls>[0],
) =>
  getCapturedSlackApiCalls(method)
    .map((call) => call.params)
    .filter((params) => params["channel_id"] === CODE_CHANNEL);

const codeChannelStatuses = () =>
  codeChannelCalls("agents.sessions.setStatus")
    .map((params) => params["status"])
    .filter((status, index, all) => status !== all[index - 1]);

describe("Slack code channels", { timeout: 120_000 }, () => {
  it("moves work to a code channel, keeps the channel in sync, and closes it", async () => {
    mockGuardianModel(["allow", "allow"]);
    const fixture = await createEngineFixture({
      experimental: { "code-channels": true },
      plugins: [githubPlugin()],
    });
    fixture.model.replyIn("fix the flaky check", openCodeChannel, "Moved.");
    fixture.model.replyIn("TASK-FLAKY", "Looking into it here.");
    fixture.model.replyIn("also check the retry", "Pushed the fix.");
    fixture.model.replyIn("why this retry count", "Three covers the flake.");
    fixture.model.replyIn(
      "wrap it up",
      {
        text: "",
        toolCalls: [
          {
            name: "closeCodeChannel",
            arguments: { summary: "SUMMARY: fixed the deploy check." },
          },
        ],
      },
      { text: "", toolCalls: [{ name: "noReply", arguments: {} }] },
    );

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

    const threadId = String(
      getCapturedSlackApiCalls("agents.conversations.create")[0]?.params[
        "session_id"
      ],
    );
    expect(codeChannelStatuses()).toEqual(["processing", "active"]);

    await fixture.recordCodeChange("github", {
      threadIds: [threadId],
      number: 42,
      openedAt: new Date(),
      providerId: "getsentry/junior#42",
      repository: { name: "getsentry/junior", providerId: "getsentry/junior" },
      state: "open",
      updatedAt: new Date(),
    });
    await codeChannelMessage(fixture, "also check the retry", "1712345.000300");

    expect(codeChannelCalls("agents.conversations.setView")).toEqual([
      expect.objectContaining({
        type: "pull_request",
        view_key: "getsentry/junior#42",
        pr_url: "https://github.com/getsentry/junior/pull/42",
      }),
    ]);
    expect(codeChannelCalls("agents.conversations.setProperties")).toEqual([
      expect.objectContaining({
        code_channel: {
          context_bar_items: [
            {
              icon: "folder",
              key: "repo:getsentry/junior",
              label: "getsentry/junior",
              url: "https://github.com/getsentry/junior",
            },
          ],
          pr_status: "open",
        },
      }),
    ]);

    await codeChannelMessage(
      fixture,
      "why this retry count",
      "1712345.000350",
      "1712345.000300",
    );
    await codeChannelMessage(fixture, "wrap it up", "1712345.000400");

    expect(codeChannelPosts()).toEqual([
      {
        text: expect.stringContaining("Looking into it here."),
        threadTs: undefined,
      },
      {
        text: expect.stringContaining("Pushed the fix."),
        threadTs: undefined,
      },
      {
        text: expect.stringContaining("Three covers the flake."),
        threadTs: fixture.slackTs("1712345.000300"),
      },
      { text: "SUMMARY: fixed the deploy check.", threadTs: undefined },
    ]);
    expect(codeChannelCalls("agents.conversations.archive")).toEqual([
      expect.objectContaining({ summary_message_ts: expect.any(String) }),
    ]);
    expect(codeChannelStatuses()).toEqual([
      "processing",
      "active",
      "processing",
      "active",
      "processing",
      "active",
      "processing",
    ]);
  });

  it("takes over a code channel that Slack made without it", async () => {
    const fixture = await createEngineFixture({
      experimental: { "code-channels": true },
    });
    queueSlackApiResponse("conversations.info", {
      status: 200,
      body: {
        ...threadsInfoOk({ channelId: CODE_CHANNEL }),
        channel: {
          ...threadsInfoOk({ channelId: CODE_CHANNEL }).channel,
          properties: {
            agent_session: { title: "login-bug" },
            record_channel: { record_type: "agent_channel" },
          },
        },
      },
    });
    fixture.model.replyIn("look at the login bug", "On it.");
    fixture.model.replyIn(
      "and the logout one",
      {
        text: "",
        toolCalls: [
          {
            name: "askUserQuestion",
            arguments: {
              questions: [
                {
                  question: "Log out every session?",
                  header: "Logout",
                  options: [
                    { label: "All", description: "Every session." },
                    { label: "Current", description: "This session." },
                  ],
                },
              ],
            },
          },
        ],
      },
      "Both done once you pick.",
    );

    const ts = fixture.slackTs("1712345.000500");
    const mention = {
      channel: CODE_CHANNEL,
      user: TEST_USER_ID,
      text: `<@${TEST_BOT_USER_ID}> look at the login bug`,
      ts,
      event_ts: ts,
    };
    await fixture.slackEvent({ ...mention, type: "app_mention" });
    await fixture.slackEvent({
      ...mention,
      type: "message",
      channel_type: "channel",
    });
    await fixture.drain();
    await codeChannelMessage(fixture, "and the logout one", "1712345.000600");

    expect(codeChannelPosts()).toEqual([
      { text: expect.stringContaining("On it."), threadTs: undefined },
      {
        text: expect.stringContaining("Both done once you pick."),
        threadTs: undefined,
      },
    ]);
    expect(codeChannelStatuses()).toEqual([
      "processing",
      "active",
      "processing",
      "suspended",
    ]);
  });

  it("keeps the work in place when Slack refuses the code channel", async () => {
    mockGuardianModel(["allow"]);
    queueSlackApiError("agents.conversations.create", {
      error: "feature_disabled",
    });
    const fixture = await createEngineFixture({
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
});
