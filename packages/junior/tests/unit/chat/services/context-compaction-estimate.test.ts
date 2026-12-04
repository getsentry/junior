import { describe, expect, it } from "vitest";
import type { PiMessage } from "@/chat/pi/messages";
import { contextProvenance } from "@/chat/conversations/provenance";
import { estimateSourceTokens } from "@/chat/services/context-compaction";
import { estimateMessagesTokens } from "@/chat/services/token-estimate";

const MODEL_ID = "anthropic/claude-sonnet-4.6";

function user(text: string): PiMessage {
  return { role: "user", content: [{ type: "text", text }], timestamp: 0 };
}

describe("estimateSourceTokens", () => {
  it("adds the pending and appended messages to a measured input", () => {
    // A rerun after a stale reply sends the saved History, which the
    // measure counted, then fragments and inputs that it did not.
    const pending = user("the steered input ".repeat(40));
    const appended = user("the step's turn context ".repeat(40));

    const estimate = estimateSourceTokens({
      modelId: MODEL_ID,
      piMessages: [user("history ".repeat(500))],
      measuredInputTokens: 10_000,
      pendingMessages: [{ message: pending, provenance: contextProvenance }],
      appendedLater: [appended],
    });

    expect(estimate).toBe(
      10_000 + estimateMessagesTokens([pending, appended], MODEL_ID),
    );
  });
});
