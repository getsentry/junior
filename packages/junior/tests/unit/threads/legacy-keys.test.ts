import { describe, expect, it } from "vitest";
import { readLegacyThreadKeys } from "@/chat/state/legacy-thread-keys";

describe("legacy Thread keys", () => {
  it("reads Conversation keys as Thread keys at any depth", () => {
    expect(
      readLegacyThreadKeys({
        conversationId: "t1",
        destination: { platform: "local", conversationId: "t1" },
        links: [{ parentConversationId: "t0", turnConversationIds: ["t2"] }],
        title: "conversationId",
      }),
    ).toEqual({
      threadId: "t1",
      destination: { platform: "local", threadId: "t1" },
      links: [{ parentThreadId: "t0", turnThreadIds: ["t2"] }],
      title: "conversationId",
    });
  });

  it("keeps the Thread key when a value has both keys", () => {
    expect(
      readLegacyThreadKeys({ conversationId: "old", threadId: "t1" }),
    ).toEqual({ threadId: "t1" });
  });

  it("returns a value without Thread keys unchanged", () => {
    const value = { items: [{ id: "a" }], at: new Date(0) };
    expect(readLegacyThreadKeys(value)).toBe(value);
  });
});
