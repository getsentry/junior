import { describe, expect, it } from "vitest";
import {
  addReactionToMessage,
  postSlackMessage,
  removeReactionFromMessage,
  slackOutboundPolicy,
} from "@/chat/slack/outbound";
import { parseSlackMessageTs } from "@/chat/slack/timestamp";
import { useAppContext } from "../../fixtures/app-context";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import {
  chatGetPermalinkOk,
  chatPostMessageOk,
} from "../../fixtures/slack/factories/api";
import {
  queueSlackApiError,
  queueSlackApiResponse,
} from "../../msw/handlers/slack-api";

function slackTs(value: string) {
  const ts = parseSlackMessageTs(value);
  if (!ts) {
    throw new Error(`Invalid test Slack message timestamp: ${value}`);
  }
  return ts;
}

const testApp = useAppContext();

describe("slack outbound boundary", () => {
  it("adds a reaction to the message", async () => {
    await addReactionToMessage(testApp(), {
      channelId: "C123",
      timestamp: slackTs("1700000000.100"),
      emoji: "thumbsup",
    });

    expect(slackApiOutbox.reactionAdds().map((call) => call.params)).toEqual([
      expect.objectContaining({
        channel: "C123",
        timestamp: "1700000000.100",
        name: "thumbsup",
      }),
    ]);
  });

  it("removes a reaction from the message", async () => {
    await removeReactionFromMessage(testApp(), {
      channelId: "C123",
      timestamp: slackTs("1700000000.100"),
      emoji: "eyes",
    });

    expect(
      slackApiOutbox.reactionRemovals().map((call) => call.params),
    ).toEqual([
      expect.objectContaining({
        channel: "C123",
        timestamp: "1700000000.100",
        name: "eyes",
      }),
    ]);
  });

  it("preserves Slack skin-tone modifiers when adding reactions", async () => {
    await addReactionToMessage(testApp(), {
      channelId: "C123",
      timestamp: slackTs("1700000000.100"),
      emoji: ":thumbsup::skin-tone-6:",
    });

    expect(
      slackApiOutbox.reactionAdds().map((call) => call.params["name"]),
    ).toEqual(["thumbsup::skin-tone-6"]);
  });

  it("treats already_reacted as idempotent success", async () => {
    queueSlackApiError("reactions.add", { error: "already_reacted" });

    await expect(
      addReactionToMessage(testApp(), {
        channelId: "C123",
        timestamp: slackTs("1700000000.100"),
        emoji: "thumbsup",
      }),
    ).resolves.toEqual({ ok: true });
  });

  it("treats no_reaction as idempotent success", async () => {
    queueSlackApiError("reactions.remove", { error: "no_reaction" });

    await expect(
      removeReactionFromMessage(testApp(), {
        channelId: "C123",
        timestamp: slackTs("1700000000.100"),
        emoji: "thumbsup",
      }),
    ).resolves.toEqual({ ok: true });
  });

  it("posts messages with mrkdwn and best-effort permalink lookup", async () => {
    queueSlackApiResponse("chat.postMessage", {
      body: chatPostMessageOk({ channel: "C123", ts: "1700000000.200" }),
    });
    queueSlackApiResponse("chat.getPermalink", {
      body: chatGetPermalinkOk({
        permalink: "https://example.invalid/message",
      }),
    });

    await expect(
      postSlackMessage(testApp(), {
        channelId: "C123",
        threadTs: "1700000000.100",
        text: "Hello from Slack",
        includePermalink: true,
      }),
    ).resolves.toEqual({
      ts: "1700000000.200",
      permalink: "https://example.invalid/message",
    });

    expect(slackApiOutbox.messages().map((call) => call.params)).toEqual([
      {
        channel: "C123",
        thread_ts: "1700000000.100",
        text: "Hello from Slack",
        // Slack receives form fields, so booleans arrive as text.
        unfurl_links: "false",
        unfurl_media: "false",
      },
    ]);
    expect(
      slackApiOutbox.calls("chat.getPermalink").map((call) => call.params),
    ).toEqual([{ channel: "C123", message_ts: "1700000000.200" }]);
  });

  it("rejects message text above Slack's truncation limit before posting", async () => {
    await expect(
      postSlackMessage(testApp(), {
        channelId: "C123",
        text: "a".repeat(slackOutboundPolicy.maxMessageTextChars + 1),
      }),
    ).rejects.toThrow("40000 character truncation limit");
    expect(slackApiOutbox.messages()).toEqual([]);
  });
});
