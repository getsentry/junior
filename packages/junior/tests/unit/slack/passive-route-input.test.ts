import { describe, expect, it } from "vitest";
import { buildSlackRouteInput } from "@/chat/providers/slack/passive-route-input";
import type { ThreadMessage } from "@/chat/state/thread";
import { createTestMessage } from "../../fixtures/slack-harness";

const ASSISTANT = { name: "Junior", userId: "U0BOT" };

function saved(
  id: string,
  role: "assistant" | "user",
  text: string,
  meta: ThreadMessage["meta"] = {},
): ThreadMessage {
  return {
    id,
    role,
    text,
    createdAtMs: 0,
    ...(role === "user"
      ? { author: { userId: "U0ALICE", fullName: "Alice" } }
      : undefined),
    meta: { slackTs: id, ...meta },
  };
}

function latest(id: string, text: string) {
  return createTestMessage({
    id,
    text,
    author: { userId: "U0BOB", userName: "bob", fullName: "Bob" },
  });
}

describe("buildSlackRouteInput", () => {
  it("orders the thread by Slack ts and renders it without Slack syntax", () => {
    const input = buildSlackRouteInput({
      assistant: ASSISTANT,
      history: [
        saved(
          "1700000000.300",
          "user",
          "thanks <@U0BOT>, <@U0BOB> can you check?",
        ),
        saved("1700000000.100", "user", "why did the deploy fail?", {
          explicitMention: true,
        }),
        saved("1700000000.200", "assistant", "The migration timed out."),
      ],
      latest: [latest("1700000000.400", "sure")],
    });

    expect(input.messages).toEqual([
      {
        authorId: "U0ALICE",
        authorName: "Alice",
        isAssistant: false,
        isBot: false,
        addressesAssistant: true,
        mentionedAuthorIds: [],
        text: "why did the deploy fail?",
      },
      {
        authorId: "assistant",
        isAssistant: true,
        isBot: false,
        addressesAssistant: false,
        mentionedAuthorIds: [],
        text: "The migration timed out.",
      },
      {
        authorId: "U0ALICE",
        authorName: "Alice",
        isAssistant: false,
        isBot: false,
        addressesAssistant: true,
        mentionedAuthorIds: ["U0BOB"],
        text: "thanks @Junior, @Bob can you check?",
      },
    ]);
    expect(input.latest).toMatchObject({ authorId: "U0BOB", text: "sure" });
  });

  it("keeps only messages sent before the latest one, timing replies without a Slack ts by when they were saved", () => {
    const input = buildSlackRouteInput({
      assistant: ASSISTANT,
      history: [
        saved("1700000000.100", "user", "why did the deploy fail?", {
          explicitMention: true,
        }),
        {
          id: "turn-1:assistant:1",
          role: "assistant",
          text: "The migration timed out.",
          createdAtMs: 1_700_000_000_200,
        },
        {
          id: "1700000000.150",
          role: "user",
          text: "it failed on canary",
          createdAtMs: 0,
          author: { userId: "U0ALICE", fullName: "Alice" },
        },
        saved("1700000000.500", "user", "<@U0BOT> can you check staging?", {
          explicitMention: true,
        }),
        {
          id: "turn-2:assistant:1",
          role: "assistant",
          text: "Staging is fine.",
          createdAtMs: 1_700_000_000_600,
        },
      ],
      latest: [latest("1700000000.400", "lunch?")],
    });

    expect(input.messages.map((message) => message.text)).toEqual([
      "why did the deploy fail?",
      "it failed on canary",
      "The migration timed out.",
    ]);
  });

  it("combines a burst of latest messages into one", () => {
    const input = buildSlackRouteInput({
      assistant: ASSISTANT,
      history: [],
      latest: [
        latest("1700000000.600", "for last week too"),
        latest("1700000000.500", "jr rerun that check"),
      ],
    });

    expect(input.latest).toEqual({
      authorId: "U0BOB",
      authorName: "Bob",
      isAssistant: false,
      isBot: false,
      addressesAssistant: false,
      mentionedAuthorIds: [],
      text: "jr rerun that check\nfor last week too",
    });
  });

  it.each([
    ["!! stop and use staging", true],
    ["<@U0BOT> ^", true],
    ["Junior, which region?", false],
    ["jr found it faster than me", false],
  ])("treats %j as addressed: %s", (text, addressed) => {
    const input = buildSlackRouteInput({
      assistant: ASSISTANT,
      history: [],
      latest: [latest("1700000000.700", text)],
    });

    expect(input.latest.addressesAssistant).toBe(addressed);
  });
});
