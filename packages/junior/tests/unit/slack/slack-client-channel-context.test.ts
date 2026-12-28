import { describe, expect, it } from "vitest";
import {
  isThreadChannel,
  isThreadScopedChannel,
  isDmChannel,
  normalizeSlackChannelId,
} from "@/chat/slack-format/ids";

describe("slack client channel context helpers", () => {
  it("normalizes canonical Slack thread-style identifiers", () => {
    expect(normalizeSlackChannelId("slack:C123:1700000000.000")).toBe("C123");
    expect(normalizeSlackChannelId("slack:D999")).toBe("D999");
  });

  it("returns raw channel IDs unchanged", () => {
    expect(normalizeSlackChannelId("C123")).toBe("C123");
    expect(normalizeSlackChannelId("G123")).toBe("G123");
    expect(normalizeSlackChannelId("D123")).toBe("D123");
  });

  it("handles invalid/empty identifiers safely", () => {
    expect(normalizeSlackChannelId(undefined)).toBeUndefined();
    expect(normalizeSlackChannelId("")).toBeUndefined();
    expect(normalizeSlackChannelId("slack:")).toBeUndefined();
  });

  it("classifies DM/canvas/conversation channels after normalization", () => {
    expect(isDmChannel("slack:D123:1700000000.000")).toBe(true);
    expect(isDmChannel("slack:C123:1700000000.000")).toBe(false);

    expect(isThreadScopedChannel("slack:C123:1700000000.000")).toBe(true);
    expect(isThreadScopedChannel("slack:G123:1700000000.000")).toBe(true);
    expect(isThreadScopedChannel("slack:D123:1700000000.000")).toBe(true);
    expect(isThreadScopedChannel("slack:X123:1700000000.000")).toBe(false);

    expect(isThreadChannel("slack:C123:1700000000.000")).toBe(true);
    expect(isThreadChannel("slack:G123:1700000000.000")).toBe(true);
    expect(isThreadChannel("slack:D123:1700000000.000")).toBe(false);
  });
});
