import { describe, expect, it } from "vitest";
import { resolveConversationPrivacy } from "@/chat/conversation-privacy";
import { useLogRecords } from "../../fixtures/logging";

const records = useLogRecords();

describe("conversation visibility logging", () => {
  it.each(["public", "private", "direct", "unknown"] as const)(
    "does not warn for confirmed %s visibility",
    (visibility) => {
      resolveConversationPrivacy({ visibility });

      expect(records).toEqual([]);
    },
  );

  it("warns when visibility is missing", () => {
    resolveConversationPrivacy({});

    expect(records).toEqual([
      expect.objectContaining({
        eventName: "conversation.visibility.defaulted",
        level: "warn",
      }),
    ]);
  });
});
