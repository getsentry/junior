import { describe, expect, it } from "vitest";
import {
  isThreadChannel,
  isThreadScopedChannel,
  isDmChannel,
  normalizeSlackConversationId,
} from "@/chat/slack/client";

describe("slack client channel context helpers", () => {
  it("normalizes canonical Slack thread-style identifiers", () => {
    expect(normalizeSlackConversationId("slack:C123:1700000000.000")).toBe(
      "C123",
    );
    expect(normalizeSlackConversationId("slack:D999")).toBe("D999");
  });

  it("returns raw channel IDs unchanged", () => {
    expect(normalizeSlackConversationId("C123")).toBe("C123");
    expect(normalizeSlackConversationId("G123")).toBe("G123");
    expect(normalizeSlackConversationId("D123")).toBe("D123");
  });

  it("handles invalid/empty identifiers safely", () => {
    expect(normalizeSlackConversationId(undefined)).toBeUndefined();
    expect(normalizeSlackConversationId("")).toBeUndefined();
    expect(normalizeSlackConversationId("slack:")).toBeUndefined();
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
