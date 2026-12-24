import { describe, expect, it, vi } from "vitest";
import { writeCompactionPlan } from "@/chat/compaction/context-compaction-swap";
import type { PiMessage } from "@/core/model/pi-messages";
import { loadConfig } from "@/config";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const OVERSIZED_CONTEXT_TEXT = "x".repeat(1_600_000);

function user(text: string, timestamp = 1): PiMessage {
  return {
    role: "user",
    content: [{ type: "text", text }],
    timestamp,
  } as PiMessage;
}

function assistantWithUsage(
  text: string,
  {
    totalTokens,
    outputTokens = 0,
    timestamp = 1,
  }: {
    totalTokens: number;
    outputTokens?: number;
    timestamp?: number;
  },
): PiMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-responses",
    provider: "openai",
    model: "test-model",
    usage: {
      input: totalTokens - outputTokens,
      output: outputTokens,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens,
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
    },
    stopReason: "stop",
    timestamp,
  } as PiMessage;
}

describe("active-turn context compaction", () => {
  const testApp = useAppContext({
    config: loadConfig({
      env: process.env,
      options: { state: { adapter: "memory" } },
    }),
  });

  it("includes provider output in measured context usage", async () => {
    const { compactActiveContextIfNeeded } =
      await import("@/chat/compaction/context-compaction");
    const summarize = vi.fn(async () => ({
      summary: "Continue from the summary.",
    }));

    const result = await compactActiveContextIfNeeded(
      {
        app: testApp(),
        contextWindowTokens: testApp().config.bot.contextWindowTokens,
        threadId: "conversation-provider-usage",
        mode: "active",
        modelId: "openai/gpt-5.4",
        piMessages: [
          user("Continue the task.", 1),
          assistantWithUsage("Work completed so far.", {
            totalTokens: 360_001,
            outputTokens: 160_001,
            timestamp: 2,
          }),
        ],
      },
      summarize,
      writeCompactionPlan,
    );

    expect(result.compacted).toBe(true);
    expect(summarize).toHaveBeenCalledOnce();
  });

  it("ignores trailing tool details outside model input", async () => {
    const { compactActiveContextIfNeeded } =
      await import("@/chat/compaction/context-compaction");
    const summarize = vi.fn();

    const result = await compactActiveContextIfNeeded(
      {
        app: testApp(),
        contextWindowTokens: testApp().config.bot.contextWindowTokens,
        threadId: "conversation-tool-details",
        mode: "active",
        modelId: "openai/gpt-5.4",
        piMessages: [
          user("Inspect the tool result.", 1),
          assistantWithUsage("Reading the requested file.", {
            totalTokens: 20_000,
            timestamp: 2,
          }),
          {
            role: "toolResult",
            toolCallId: "read-1",
            toolName: "readFile",
            content: [{ type: "text", text: "Visible result." }],
            details: { internalPayload: OVERSIZED_CONTEXT_TEXT },
            isError: false,
            timestamp: 3,
          } as PiMessage,
        ],
      },
      summarize,
      writeCompactionPlan,
    );

    expect(result).toEqual({ compacted: false, reason: "below_threshold" });
    expect(summarize).not.toHaveBeenCalled();
  });
});
