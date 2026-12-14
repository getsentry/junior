import { describe, expect, it, vi } from "vitest";
import { compat__writeCompactionPlan } from "@/chat/services/compat__compaction-pending";
import type { ActiveContextCompactionArgs } from "@/chat/services/context-compaction";
import { compactionDetailsSchema } from "@/chat/services/context-compaction-plan";
import { writeCompactionPlan } from "@/chat/services/context-compaction-swap";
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

function textOf(message: PiMessage): string {
  return (
    (message as { content?: Array<{ text?: string }> }).content
      ?.map((part) => part.text ?? "")
      .join("\n") ?? ""
  );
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
      await import("@/chat/services/context-compaction");
    const summarize = vi.fn(async () => ({
      summary: "Continue from the summary.",
    }));

    const result = await compactActiveContextIfNeeded(
      {
        app: testApp(),
        contextWindowTokens: testApp().config.bot.contextWindowTokens,
        conversationId: "conversation-provider-usage",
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
      await import("@/chat/services/context-compaction");
    const summarize = vi.fn();

    const result = await compactActiveContextIfNeeded(
      {
        app: testApp(),
        contextWindowTokens: testApp().config.bot.contextWindowTokens,
        conversationId: "conversation-tool-details",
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

  it("replaces oversized tool history with continuation state", async () => {
    const { compactActiveContextIfNeeded } =
      await import("@/chat/services/context-compaction");
    const { commitMessages, loadThreadProjection } =
      await import("@/threads/projection");
    const threadId = "conversation-active-capacity";
    await commitMessages(testApp(), {
      conversationId: threadId,
      messages: [user("Make the requested edit.", 1)],
    });
    const { changeTodos } = await import("@/chat/todos/store");
    const self = { conversationId: threadId };
    const {
      todos: [edit, test],
    } = await changeTodos(testApp(), testApp().sql, {
      conversationId: threadId,
      nowMs: 1,
      change: {
        add: [
          {
            title: "Apply requested edit",
            status: "in_progress",
            assignee: self,
          },
          { title: "Run focused test", status: "open", assignee: self },
          { title: "Read the file", status: "done", assignee: self },
        ],
        update: [],
        remove: [],
      },
    });
    const activeMessages = [
      user(
        "<runtime-turn-context>\nFresh runtime context\n</runtime-turn-context>",
        2,
      ),
      user("Make the requested edit.", 3),
      {
        ...assistantWithUsage("", {
          totalTokens: 20_000,
          timestamp: 4,
        }),
        content: [
          {
            type: "toolCall",
            id: "todos-active",
            name: "todos_updateTodos",
            arguments: {
              add: [
                { title: "Apply requested edit" },
                { title: "Run focused test" },
                { title: "Read the file", status: "done" },
              ],
            },
          },
        ],
        stopReason: "toolUse",
      } as PiMessage,
      {
        role: "toolResult",
        toolCallId: "todos-active",
        toolName: "todos_updateTodos",
        content: [{ type: "text", text: "To-dos updated" }],
        isError: false,
        timestamp: 5,
      } as PiMessage,
      {
        role: "toolResult",
        toolCallId: "edit-1",
        toolName: "editFile",
        content: [{ type: "text", text: OVERSIZED_CONTEXT_TEXT }],
        isError: false,
        timestamp: 6,
      } as PiMessage,
    ];
    const args: ActiveContextCompactionArgs = {
      app: testApp(),
      contextWindowTokens: testApp().config.bot.contextWindowTokens,
      conversationId: threadId,
      mode: "active",
      modelId: "openai/gpt-5.4",
      pendingMessages: [
        {
          message: user(
            "<current-instruction>\nAlso run the focused test.\n</current-instruction>",
            7,
          ),
          provenance: {
            authority: "instruction",
            actor: {
              platform: "slack",
              teamId: "T123",
              userId: "U_STEER",
              userName: "steering-user",
            },
          },
        },
      ],
      piMessages: activeMessages,
    };
    const result = await compactActiveContextIfNeeded(
      args,
      async () => ({ summary: "No outstanding asks." }),
      compat__writeCompactionPlan(args),
    );

    expect(result.compacted).toBe(true);
    expect(result.piMessages).toHaveLength(3);
    expect(textOf(result.piMessages![0]!)).toContain(
      "<runtime-turn-context>\nFresh runtime context\n</runtime-turn-context>",
    );
    expect(textOf(result.piMessages![0]!)).not.toContain(
      "<current-instruction>",
    );
    expect(textOf(result.piMessages![1]!)).toBe(
      "<current-instruction>\nAlso run the focused test.\n</current-instruction>",
    );
    expect(textOf(result.piMessages![2]!)).toContain("No outstanding asks.");
    // One snapshot of the open To-dos replaces them in summarized history.
    const summary = textOf(result.piMessages![2]!);
    expect(
      summary.split('<plugin-contribution plugin="todos"').length - 1,
    ).toBe(1);
    expect(summary).toContain(
      [
        `- TODO-${edit!.id} (in_progress, assignee self): Apply requested edit`,
        `- TODO-${test!.id} (open, assignee self): Run focused test`,
        "  </plugin-contribution>",
      ].join("\n"),
    );
    expect(summary).not.toContain("Read the file");
    expect(textOf(result.piMessages![2]!)).not.toContain(
      "<runtime-turn-context>",
    );
    expect(textOf(result.piMessages![2]!)).not.toContain(
      "<current-instruction>",
    );
    await expect(
      commitMessages(testApp(), {
        conversationId: threadId,
        messages: result.piMessages!,
      }),
    ).resolves.toBeDefined();
    const durable = (
      await loadThreadProjection(testApp(), { conversationId: threadId })
    ).messages;
    expect(durable).toEqual(result.piMessages);
    const projection = await loadThreadProjection(testApp(), {
      conversationId: threadId,
    });
    expect(projection.provenance[0]).toEqual({ authority: "context" });
    expect(projection.provenance[1]).toMatchObject({
      authority: "instruction",
      actor: { userId: "U_STEER" },
    });
    expect(projection.provenance[2]).toEqual({ authority: "context" });
    const compactionEvent = (
      await testApp().stores.events.loadHistory(threadId)
    ).find((event) => event.data.type === "compaction");
    expect(compactionEvent?.data).toMatchObject({
      type: "compaction",
      modelId: "openai/gpt-5.4",
      summary: "No outstanding asks.",
      details: {
        reason: "capacity",
        triggerTokens: 360_000,
        inputLimitTokens: 380_000,
        inputMessageCount: 6,
        retainedMessageCount: 1,
        summaryChars: 20,
      },
    });
    const details = compactionDetailsSchema.parse(
      compactionEvent?.data.type === "compaction"
        ? compactionEvent.data.details
        : undefined,
    );
    expect(details.estimatedInputTokens).toBeGreaterThan(360_000);
    expect(details.replacementInputTokens).toBeLessThan(380_000);
  });
});
