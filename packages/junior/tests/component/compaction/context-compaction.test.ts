import { describe, expect, it } from "vitest";
import { writeCompactionPlan } from "@/chat/compaction/context-compaction-swap";
import type { PiMessage } from "@/core/model/pi-messages";
import { loadConfig } from "@/config";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

function user(text: string, timestamp = 1): PiMessage {
  return {
    role: "user",
    content: [{ type: "text", text }],
    timestamp,
  } as PiMessage;
}

describe("context compaction projection reset", () => {
  const testApp = useAppContext({
    config: loadConfig({
      env: process.env,
      options: { state: { adapter: "memory" } },
    }),
  });

  it("counts retained runtime context in the replacement hard limit", async () => {
    const { compactActiveContextIfNeeded, ContextInputLimitExceededError } =
      await import("@/chat/compaction/context-compaction");
    const { commitMessages, loadThreadProjection } =
      await import("@/threads/projection");
    const threadId = "conversation-active-pending-hard-limit";
    const original = [user("Keep this committed history.", 1)];
    await commitMessages(testApp(), {
      threadId,
      messages: original,
    });

    await expect(
      compactActiveContextIfNeeded(
        {
          app: testApp(),
          contextWindowTokens: testApp().config.bot.contextWindowTokens,
          threadId,
          mode: "active",
          modelId: "openai/gpt-5.4",
          pendingMessages: [
            {
              message: {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: `<runtime-turn-context>\n${"y".repeat(1_400_000)}\n</runtime-turn-context>`,
                  },
                  {
                    type: "text",
                    text: "<current-instruction>\nRetain exactly.\n</current-instruction>",
                  },
                ],
                timestamp: 3,
              } as PiMessage,
              provenance: { authority: "instruction" },
            },
          ],
          piMessages: [
            ...original,
            {
              role: "toolResult",
              toolCallId: "tool-1",
              toolName: "oversized",
              content: [{ type: "text", text: "x".repeat(1_600_000) }],
              isError: false,
              timestamp: 2,
            } as PiMessage,
          ],
        },
        async () => ({ summary: "s".repeat(200_000) }),
        writeCompactionPlan,
      ),
    ).rejects.toBeInstanceOf(ContextInputLimitExceededError);
    expect(
      (await loadThreadProjection(testApp(), { threadId })).messages,
    ).toEqual(original);
  });
});
