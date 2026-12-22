import { describe, expect, it } from "vitest";
import type { UnreadInput } from "@/core/turn/inbox";
import { takenInputMessages } from "@/core/turn/input-messages";

function input(inputId: string, payload: Record<string, unknown>): UnreadInput {
  return {
    inputId,
    actorIdentityId: null,
    groupKey: "thread",
    payload,
    sentAt: new Date(Date.UTC(2026, 11, 20, 8, 0, 0)),
    source: { kind: "local" },
    traceContext: null,
    attemptedAt: null,
  };
}

describe("takenInputMessages", () => {
  it("takes the stored Message, then the legacy Message, of each input", () => {
    const legacy = { text: "Check the old deploy." };
    expect(
      takenInputMessages(
        [
          input("a", { message: { messageId: "m-a", text: "Check it." } }),
          input("b", { text: "Check the old deploy." }),
        ],
        new Map([["b", legacy]]),
      ).map(({ inputId, messageId, message }) => ({
        inputId,
        messageId,
        message,
      })),
    ).toEqual([
      {
        inputId: "a",
        messageId: "m-a",
        message: { messageId: "m-a", text: "Check it." },
      },
      { inputId: "b", messageId: "inbox:b", message: legacy },
    ]);
  });

  it("fails the take for an input with no Message", () => {
    expect(() =>
      takenInputMessages([input("a", { text: "Check it." })], new Map()),
    ).toThrow("Input a has no Message to write");
  });
});
