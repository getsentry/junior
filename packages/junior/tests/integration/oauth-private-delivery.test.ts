import { describe, expect, it } from "vitest";
import { deliverSlackSignIn } from "@/chat/slack/oauth-private-delivery";
import {
  TEST_CHANNEL_ID,
  TEST_THREAD_TS,
  TEST_USER_ID,
} from "../fixtures/slack/factories/ids";
import { getCapturedSlackApiCalls } from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

describe("OAuth private Slack delivery", () => {
  it("delivers a channel authorization button ephemerally", async () => {
    const authorizationUrl = "https://junior.example.com/_junior/connect/link";
    const result = await deliverSlackSignIn(
      testApp(),
      {
        authorizationUrl,
        label: "Connect to Hex",
        completionText: "Once you've authorized, I'll continue automatically.",
        expiresInMs: 60_000,
      },
      {
        channelId: TEST_CHANNEL_ID,
        threadTs: TEST_THREAD_TS,
        userId: TEST_USER_ID,
      },
    );

    expect(result).toBe("in_context");
    expect(getCapturedSlackApiCalls("chat.postEphemeral")).toMatchObject([
      {
        params: {
          channel: TEST_CHANNEL_ID,
          thread_ts: TEST_THREAD_TS,
          user: TEST_USER_ID,
          text: expect.stringContaining(`<${authorizationUrl}|Connect to Hex>`),
          blocks: [{ accessory: { type: "button", url: authorizationUrl } }],
        },
      },
    ]);
    expect(getCapturedSlackApiCalls("conversations.open")).toEqual([]);
    expect(getCapturedSlackApiCalls("chat.postMessage")).toEqual([]);
  });
});
