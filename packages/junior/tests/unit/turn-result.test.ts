import { describe, expect, it } from "vitest";
import { asksPerson } from "@/chat/services/turn-result";

describe("buildTurnResult", () => {
  it("finds a question that a tool asked a person", () => {
    const asked = {
      role: "toolResult",
      toolName: "askUserQuestion",
      isError: false,
      content: [{ type: "text", text: "{}" }],
      details: { awaits_answer: true, item: { id: "item-1" } },
    };
    const noReply = {
      role: "toolResult",
      toolName: "noReply",
      isError: false,
      content: [{ type: "text", text: "{}" }],
      details: {},
    };
    expect(asksPerson([asked, noReply])).toBe(true);
    expect(asksPerson([{ ...asked, isError: true }, noReply])).toBe(false);
    expect(asksPerson([noReply])).toBe(false);
  });
});
