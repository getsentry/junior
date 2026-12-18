import { describe, expect, it } from "vitest";
import {
  deliverOAuthAuthorization,
  deliverPrivateMessage,
} from "@/chat/oauth-flow";
import {
  TEST_CHANNEL_ID,
  TEST_DM_CHANNEL_ID,
  TEST_THREAD_TS,
  TEST_USER_ID,
} from "../fixtures/slack/factories/ids";
import {
  getCapturedSlackApiCalls,
  queueSlackApiError,
} from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";
import { openOAuthLink } from "../fixtures/oauth-gateway";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";

const testApp = useAppContext({
  env: { JUNIOR_BASE_URL: "https://junior.example.com" },
});

describe("OAuth private Slack delivery", () => {
  it("delivers a channel authorization button through the Junior link ephemerally", async () => {
    const authorizationUrl =
      "https://example.com/oauth/authorize?state=private";
    const result = await deliverOAuthAuthorization(
      testApp(),
      {
        authorizationUrl,
        label: "Connect to Hex",
        completionText: "Once you've authorized, I'll continue automatically.",
        expiresInMs: 60_000,
      },
      {
        channelId: TEST_CHANNEL_ID,
        state: "private",
        threadTs: TEST_THREAD_TS,
        userId: TEST_USER_ID,
      },
    );

    expect(result).toBe("in_context");
    const [link] = slackApiOutbox.authorizationLinks(TEST_USER_ID);
    expect(link).toMatch(/^https:\/\/junior\.example\.com\/_junior\/connect\//);
    expect(getCapturedSlackApiCalls("chat.postEphemeral")).toMatchObject([
      {
        params: {
          channel: TEST_CHANNEL_ID,
          thread_ts: TEST_THREAD_TS,
          user: TEST_USER_ID,
          text: expect.stringContaining(`<${link}|Connect to Hex>`),
        },
      },
    ]);
    await expect(openOAuthLink(testApp(), link!)).resolves.toMatchObject({
      providerUrl: authorizationUrl,
      state: "private",
    });
    expect(getCapturedSlackApiCalls("conversations.open")).toEqual([]);
    expect(getCapturedSlackApiCalls("chat.postMessage")).toEqual([]);
  });

  it("delivers a direct-message authorization link in the existing DM", async () => {
    const result = await deliverPrivateMessage(testApp(), {
      channelId: TEST_DM_CHANNEL_ID,
      threadTs: TEST_THREAD_TS,
      userId: TEST_USER_ID,
      text: "Authorize privately",
    });

    expect(result).toBe("in_context");
    expect(getCapturedSlackApiCalls("chat.postEphemeral")).toEqual([]);
    expect(getCapturedSlackApiCalls("conversations.open")).toEqual([]);
    expect(getCapturedSlackApiCalls("chat.postMessage")).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({
          channel: TEST_DM_CHANNEL_ID,
          thread_ts: TEST_THREAD_TS,
          text: "Authorize privately",
        }),
      }),
    ]);
  });

  it("falls back to a direct message when ephemeral delivery fails", async () => {
    queueSlackApiError("chat.postEphemeral", {
      error: "channel_not_found",
    });

    const result = await deliverPrivateMessage(testApp(), {
      channelId: TEST_CHANNEL_ID,
      threadTs: TEST_THREAD_TS,
      userId: TEST_USER_ID,
      text: "Authorize privately",
    });

    expect(result).toBe("fallback_dm");
    expect(getCapturedSlackApiCalls("conversations.open")).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({ users: TEST_USER_ID }),
      }),
    ]);
    expect(getCapturedSlackApiCalls("chat.postMessage")).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({
          channel: TEST_DM_CHANNEL_ID,
          text: "Authorize privately",
        }),
      }),
    ]);
  });
});
