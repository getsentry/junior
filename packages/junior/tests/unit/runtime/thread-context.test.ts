import { describe, expect, it } from "vitest";
import {
  getMessageTs,
  stripLeadingBotMention,
} from "@/chat/slack/message/addressing";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

describe("stripLeadingBotMention", () => {
  it("strips the Slack adapter's normalized bot user id mention", () => {
    expect(
      stripLeadingBotMention("@U0BOT start the incident summary", {
        botUserName: testApp().config.bot.name,
        botUserId: "U0BOT",
        stripLeadingSlackMentionToken: true,
      }),
    ).toBe("start the incident summary");
  });

  it("keeps non-bot normalized mentions intact", () => {
    expect(
      stripLeadingBotMention("@U0OTHER ask junior for help", {
        botUserName: testApp().config.bot.name,
        botUserId: "U0BOT",
        stripLeadingSlackMentionToken: true,
      }),
    ).toBe("@U0OTHER ask junior for help");
  });

  it("preserves a referenced user after the leading bot mention", () => {
    expect(
      stripLeadingBotMention("<@U0BOT> <@U0OTHER> status?", {
        botUserName: testApp().config.bot.name,
        botUserId: "U0BOT",
        stripLeadingSlackMentionToken: true,
      }),
    ).toBe("<@U0OTHER> status?");
  });
});

describe("getMessageTs", () => {
  it("uses a direct normalized message timestamp first", () => {
    expect(
      getMessageTs({
        raw: {
          ts: "1700000000.100",
        },
        ts: "1700000000.200",
      } as any),
    ).toBe("1700000000.200");
  });

  it("uses the raw Slack message timestamp when direct ts is absent", () => {
    expect(
      getMessageTs({
        raw: {
          ts: "1700000000.300",
        },
      } as any),
    ).toBe("1700000000.300");
  });

  it("falls back to the nested Slack message timestamp", () => {
    expect(
      getMessageTs({
        raw: {
          message: {
            ts: "1700000000.400",
          },
        },
      } as any),
    ).toBe("1700000000.400");
  });
});
