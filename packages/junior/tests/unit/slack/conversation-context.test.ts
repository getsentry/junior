import { describe, expect, it } from "vitest";
import {
  formatSlackChannelContextLabel,
  formatSlackChannelRedactedLabel,
  formatSlackChannelTypeLabel,
  resolveSlackChannelTypeFromMessage,
  resolveSlackChannelContext,
  resolveSlackChannelContextFromThreadId,
  slackChannelTypeFromThreadInfo,
} from "@/chat/slack/channel-context";

describe("Slack conversation prompt context", () => {
  it("includes public channel names", () => {
    expect(
      resolveSlackChannelContext({
        channelId: "C123",
        channelName: "engineering",
        channelType: "channel",
      }),
    ).toEqual({
      type: "public_channel",
      name: "#engineering",
      visibility: "public",
    });
  });

  it("keeps a set channel topic and drops a blank description", () => {
    expect(
      resolveSlackChannelContext({
        channelId: "C123",
        channelName: "engineering",
        channelTopic: " Deploy freeze until Friday ",
        channelDescription: "   ",
        channelType: "channel",
      }),
    ).toEqual({
      type: "public_channel",
      name: "#engineering",
      topic: "Deploy freeze until Friday",
      visibility: "public",
    });
  });

  it("includes private conversation names when Slack provides them", () => {
    expect(
      resolveSlackChannelContext({
        channelId: "G123",
        channelName: "private-roadmap",
        channelType: "group",
      }),
    ).toEqual({
      type: "private_channel",
      name: "#private-roadmap",
      visibility: "private",
    });
    expect(
      resolveSlackChannelContext({
        channelId: "G456",
        channelName: "mpdm-alice--bob-1",
        channelType: "mpim",
      }),
    ).toEqual({
      type: "group_dm",
      name: "mpdm-alice--bob-1",
      visibility: "private",
    });
    expect(
      resolveSlackChannelContext({
        channelId: "D123",
        channelName: "alice",
        channelType: "im",
      }),
    ).toEqual({
      type: "direct_message",
      name: "alice",
      visibility: "private",
    });
  });

  it("uses a conservative type when only a G-prefixed ID is known", () => {
    expect(
      resolveSlackChannelContext({
        channelId: "G123",
        channelName: "maybe-private",
      }),
    ).toEqual({
      type: "private_channel_or_group_dm",
      name: "#maybe-private",
    });
  });

  it("classifies a C-prefixed channel private when Slack reports channel_type group", () => {
    expect(
      resolveSlackChannelContext({
        channelId: "C123",
        channelName: "actually-private",
        channelType: "group",
      }),
    ).toMatchObject({ visibility: "private" });
  });

  it("leaves visibility undefined for C-prefixed ids without a signal", () => {
    expect(
      resolveSlackChannelContext({
        channelId: "C123",
        channelName: "maybe-public",
      }),
    ).toEqual({ type: "public_channel", name: "#maybe-public" });
  });

  it("extracts Slack channel type from message-like raw payloads", () => {
    expect(
      resolveSlackChannelTypeFromMessage({
        raw: {
          channel_type: "mpim",
        },
      }),
    ).toBe("mpim");
  });

  it("maps live conversation metadata to the event channel type", () => {
    const info = {
      isChannel: false,
      isIm: false,
      isMpim: false,
      isPrivate: false,
    };
    expect(slackChannelTypeFromThreadInfo({ ...info, isChannel: true })).toBe(
      "channel",
    );
    // Slack reports a private channel as a channel that is private.
    expect(
      slackChannelTypeFromThreadInfo({
        ...info,
        isChannel: true,
        isPrivate: true,
      }),
    ).toBe("group");
    // Slack reports a group direct message as private too.
    expect(
      slackChannelTypeFromThreadInfo({
        ...info,
        isMpim: true,
        isPrivate: true,
      }),
    ).toBe("mpim");
    expect(slackChannelTypeFromThreadInfo({ ...info, isIm: true })).toBe("im");
    expect(slackChannelTypeFromThreadInfo(info)).toBeUndefined();
  });

  it("formats labels from the shared conversation type vocabulary", () => {
    expect(formatSlackChannelTypeLabel("public_channel")).toBe(
      "Public Channel",
    );
    expect(formatSlackChannelTypeLabel("private_channel")).toBe(
      "Private Channel",
    );
    expect(formatSlackChannelTypeLabel("group_dm")).toBe("Group DM");
    expect(formatSlackChannelTypeLabel("direct_message")).toBe(
      "Direct Message",
    );
    expect(formatSlackChannelTypeLabel("private_channel_or_group_dm")).toBe(
      "Private Channel or Group DM",
    );
  });

  it("uses conversation names before falling back to type labels", () => {
    expect(
      formatSlackChannelContextLabel({
        type: "public_channel",
        name: "#engineering",
      }),
    ).toBe("#engineering");
    expect(
      formatSlackChannelContextLabel({
        type: "direct_message",
        name: "alice",
      }),
    ).toBe("alice");
    expect(
      formatSlackChannelContextLabel({
        type: "direct_message",
      }),
    ).toBe("Direct Message");
  });

  it("redacts conversation names for trace and reporting labels", () => {
    expect(
      formatSlackChannelRedactedLabel({
        type: "private_channel",
        name: "#private-roadmap",
      }),
    ).toBe("Private Channel");
    expect(
      formatSlackChannelRedactedLabel({
        type: "public_channel",
        name: "#engineering",
      }),
    ).toBe("Public Channel");
  });

  it("uses confirmed persisted visibility when resolving stored threads", () => {
    expect(
      resolveSlackChannelContextFromThreadId({
        slackThreadId: "slack:C123:1700000000.000100",
        visibility: "private",
      }),
    ).toMatchObject({ type: "private_channel", visibility: "private" });
    expect(
      resolveSlackChannelContextFromThreadId({
        slackThreadId: "slack:D123:1700000000.000100",
        visibility: "private",
      }),
    ).toMatchObject({ type: "direct_message", visibility: "private" });
  });
});
