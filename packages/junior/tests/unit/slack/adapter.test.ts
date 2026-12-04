import { SlackAdapter } from "@chat-adapter/slack";
import { describe, expect, it } from "vitest";
import { createJuniorSlackAdapter } from "@/chat/slack/adapter";

describe("createJuniorSlackAdapter", () => {
  it("returns the upstream adapter without patching private internals", () => {
    const adapter = createJuniorSlackAdapter({
      botToken: "xoxb-test",
      signingSecret: "test-signing-secret",
    });

    expect(Object.getPrototypeOf(adapter)).toBe(SlackAdapter.prototype);
    expect(Object.getOwnPropertyNames(adapter)).toEqual(
      Object.getOwnPropertyNames(
        new SlackAdapter({
          botToken: "xoxb-test",
          signingSecret: "test-signing-secret",
        }),
      ),
    );
  });
});
