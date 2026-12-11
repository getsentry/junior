import { describe, expect, it } from "vitest";
import { resolveThreadPrivacy } from "@/chat/thread-privacy";
import { useLogRecords } from "../../fixtures/logging";

const records = useLogRecords();

describe("conversation visibility logging", () => {
  it.each(["public", "private", "direct", "unknown"] as const)(
    "does not warn for confirmed %s visibility",
    (visibility) => {
      resolveThreadPrivacy({ visibility });

      expect(records).toEqual([]);
    },
  );

  it("warns when visibility is missing", () => {
    resolveThreadPrivacy({});

    expect(records).toEqual([
      expect.objectContaining({
        eventName: "conversation.visibility.defaulted",
        level: "warn",
      }),
    ]);
  });
});
