import { getAppContext } from "@/app/context";
import { beforeEach, describe, expect, it } from "vitest";
import { writeCompactionPlan } from "@/chat/services/context-compaction-swap";
import type { PiMessage } from "@/chat/pi/messages";
import { loadConfig } from "@/config";
import { installTestAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

function user(text: string, timestamp = 1): PiMessage {
  return {
    role: "user",
    content: [{ type: "text", text }],
    timestamp,
  } as PiMessage;
}

function textOf(message: PiMessage): string {
  return (
    (message as { content?: Array<{ text?: string }> }).content
      ?.map((part) => part.text ?? "")
      .join("\n") ?? ""
  );
}

describe("active context compaction instruction recovery", () => {
  beforeEach(() => {
    installTestAppContext({
      config: loadConfig({
        env: process.env,
        options: { state: { adapter: "memory" } },
      }),
    });
  });

  it("retains the latest instruction event verbatim without pending messages", async () => {
    const { compactActiveContextIfNeeded } =
      await import("@/chat/services/context-compaction");
    const { commitMessages, loadConversationProjection } =
      await import("@/chat/conversations/projection");
    const conversationId = "active-compaction-instruction-recovery";
    const instruction = user(
      '<current-instruction author_id="U123" author_name="Alice Example" slack_ts="1712345.000100">\nMake the requested edit.\n</current-instruction>',
      1,
    );
    const repeatedContext = user("Make the requested edit.", 2);
    await commitMessages(getAppContext(), {
      conversationId,
      messages: [instruction, repeatedContext],
      provenance: [
        {
          authority: "instruction",
          actor: {
            platform: "slack",
            teamId: "T123",
            userId: "U123",
            userName: "alice",
            fullName: "Alice Example",
          },
        },
        { authority: "context" },
      ],
    });

    const result = await compactActiveContextIfNeeded(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "active",
        modelId: "openai/gpt-5.4",
        piMessages: [
          instruction,
          repeatedContext,
          {
            role: "toolResult",
            toolCallId: "edit-1",
            toolName: "editFile",
            content: [{ type: "text", text: "x".repeat(1_600_000) }],
            isError: false,
            timestamp: 3,
          } as PiMessage,
        ],
      },
      async () => ({ summary: "No outstanding asks." }),
      writeCompactionPlan,
    );

    expect(result.compacted).toBe(true);
    expect(result.piMessages).toHaveLength(2);
    expect(result.piMessages![0]).toEqual(instruction);
    expect(textOf(result.piMessages![1]!)).toContain("No outstanding asks.");
    expect(textOf(result.piMessages![1]!)).not.toContain(
      "<current-instruction>",
    );

    const projection = await loadConversationProjection(getAppContext(), {
      conversationId,
    });
    expect(projection.messages[0]).toEqual(instruction);
    expect(projection.provenance[0]).toMatchObject({
      authority: "instruction",
      actor: {
        platform: "slack",
        teamId: "T123",
        userId: "U123",
        userName: "alice",
        fullName: "Alice Example",
      },
    });
    expect(textOf(projection.messages[1]!)).toContain("No outstanding asks.");
    expect(projection.provenance[1]).toEqual({ authority: "context" });
  });
});
