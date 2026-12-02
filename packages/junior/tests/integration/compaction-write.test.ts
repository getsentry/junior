import { describe, expect, it, vi } from "vitest";
import {
  commitMessages,
  loadConversationProjection,
} from "@/chat/conversations/projection";
import type { PiMessage } from "@/chat/pi/messages";
import type { ActiveContextCompactionArgs } from "@/chat/services/context-compaction";
import { estimateReplacementTokens } from "@/chat/services/context-compaction-tokens";
import type {
  CompactionPlan,
  CompactionSource,
} from "@/chat/services/context-compaction-plan";
import { compat__writeCompactionPlan } from "@/chat/services/compat__compaction-pending";
import {
  compactWithPreparedSummary,
  writeCompactionPlan,
} from "@/chat/services/context-compaction-swap";
import { contextProvenance } from "@/chat/conversations/provenance";
import { historyItemFromPiMessage } from "@/core/history/items";
import { loadAgentHistory } from "@/core/history/read";
import { committedHistoryFromAgentHistory } from "@/turn-steps/compaction-history";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

// A caller that commits a compaction itself, such as a core Turn, passes its
// own write. It gets the plan that main would write, and nothing is written
// until it commits that plan.

const MODEL_ID = "openai/gpt-5.4";
// Above the compaction threshold of the default 400k token window.
const OVERSIZED_TEXT = "x".repeat(1_600_000);
const SUMMARY = "The person asked for the deploy checksum of build 7421.";

function user(text: string, timestamp: number): PiMessage {
  return {
    role: "user",
    content: [{ type: "text", text }],
    timestamp,
  } as PiMessage;
}

function assistant(text: string, timestamp: number): PiMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-responses",
    provider: "openai",
    model: "test-model",
    usage: {},
    stopReason: "stop",
    timestamp,
  } as PiMessage;
}

function toolCall(id: string, timestamp: number): PiMessage {
  return {
    ...assistant("", timestamp),
    content: [{ type: "toolCall", id, name: "bash", arguments: {} }],
    stopReason: "toolUse",
  } as PiMessage;
}

function toolResult(id: string, text: string, timestamp: number): PiMessage {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: "bash",
    content: [{ type: "text", text }],
    isError: false,
    timestamp,
  } as PiMessage;
}

function turn(resultText: string): PiMessage[] {
  return [
    user("<current-instruction>Find build 7421.</current-instruction>", 1),
    toolCall("call-1", 2),
    toolResult("call-1", resultText, 3),
    assistant("Found build 7421.", 4),
  ];
}

function args(
  conversationId: string,
  piMessages: PiMessage[],
  extra: Partial<ActiveContextCompactionArgs> = {},
): ActiveContextCompactionArgs {
  return {
    app: testApp(),
    contextWindowTokens: testApp().config.bot.contextWindowTokens,
    conversationId,
    mode: "active",
    modelId: MODEL_ID,
    piMessages,
    ...extra,
  };
}

/** A write that keeps each plan and its source and writes nothing. */
function keepingWrite() {
  const plans: CompactionPlan[] = [];
  const sources: CompactionSource[] = [];
  const write = vi.fn(
    async (
      _app: unknown,
      _conversationId: string,
      plan: CompactionPlan,
      source: CompactionSource,
    ) => {
      plans.push(plan);
      sources.push(source);
      return { compacted: true };
    },
  );
  return { plans, sources, write };
}

async function compactionEvents(conversationId: string) {
  const events =
    await testApp().stores.events.loadCurrentHistory(conversationId);
  return events.filter((event) => event.data.type === "compaction");
}

describe("compaction with a caller's write", () => {
  it("gives the swap's plan, fenced on its History version, and writes nothing", async () => {
    const conversationId = "local:web:compaction-write-swap";
    const history = turn(OVERSIZED_TEXT);
    const committed = await commitMessages(testApp(), {
      conversationId,
      messages: history,
    });
    await testApp().stores.events.append(conversationId, [
      {
        createdAtMs: Date.now(),
        data: {
          type: "compaction_prepared",
          markSeq: committed.committedSeq,
          historyVersion: committed.historyVersion,
          modelId: MODEL_ID,
          outcome: "ready",
          summary: SUMMARY,
        },
      },
    ]);
    const { plans, write } = keepingWrite();

    const result = await compactWithPreparedSummary(
      args(conversationId, history),
      async () => ({ summary: "Unused." }),
      write,
    );

    expect(result).toEqual({ compacted: true });
    expect(plans).toHaveLength(1);
    const [plan] = plans;
    expect(write).toHaveBeenCalledWith(testApp(), conversationId, plan, "swap");
    expect(plan!.expectedHistoryVersion).toBe(committed.historyVersion);
    expect(plan!.replacement.data.summary).toBe(SUMMARY);
    expect(await compactionEvents(conversationId)).toHaveLength(0);

    // Main's write commits the same plan as its next History version.
    const written = await writeCompactionPlan(testApp(), conversationId, plan!);
    expect(written.compacted).toBe(true);
    const projection = await loadConversationProjection(testApp(), {
      conversationId,
    });
    expect(projection.messages).toEqual(
      plan!.entries.map((entry) => entry.message),
    );
    expect(projection.replacementSeq).toBeDefined();
  });

  it("gives a summary's plan with its cost and writes nothing", async () => {
    const conversationId = "local:web:compaction-write-summary";
    const history = turn(OVERSIZED_TEXT);
    await commitMessages(testApp(), { conversationId, messages: history });
    const { plans, write } = keepingWrite();

    const result = await compactWithPreparedSummary(
      args(conversationId, history),
      async () => ({ summary: SUMMARY, costUsd: 0.25 }),
      write,
    );

    expect(result).toEqual({ compacted: true });
    expect(plans).toHaveLength(1);
    expect(plans[0]!.expectedHistoryVersion).toBeUndefined();
    expect(plans[0]!.replacement.data).toMatchObject({
      type: "compaction",
      summary: SUMMARY,
      costUsd: 0.25,
    });
    expect(await compactionEvents(conversationId)).toHaveLength(0);
  });

  it("counts messages appended later toward the trigger, and leaves them out", async () => {
    const conversationId = "local:web:compaction-write-appended";
    const history = turn("x".repeat(1_000_000));
    await commitMessages(testApp(), { conversationId, messages: history });
    const appended = user("y".repeat(480_000), 5);
    const summarize = vi.fn(async () => ({ summary: SUMMARY }));

    const below = await compactWithPreparedSummary(
      args(conversationId, history),
      summarize,
      keepingWrite().write,
    );
    expect(below).toEqual({ compacted: false, reason: "below_threshold" });

    const { plans, write } = keepingWrite();
    const result = await compactWithPreparedSummary(
      args(conversationId, history, { appendedLater: [appended] }),
      summarize,
      write,
    );

    expect(result).toEqual({ compacted: true });
    expect(summarize).toHaveBeenCalledWith(history, undefined);
    const messages = plans[0]!.entries.map((entry) => entry.message);
    expect(messages).not.toContainEqual(appended);
    // The replacement's estimate is the request that follows it.
    expect(plans[0]!.replacement.data.details.replacementInputTokens).toBe(
      estimateReplacementTokens([...messages, appended], MODEL_ID),
    );
  });

  it.each(["blocking", "active"] as const)(
    "counts the pending messages of a %s compaction and leaves them out, and main's write puts them back",
    async (mode) => {
      const conversationId = `local:web:compaction-write-pending-${mode}`;
      const history = turn(OVERSIZED_TEXT);
      await commitMessages(testApp(), { conversationId, messages: history });
      const instruction = user(
        "<current-instruction>And the checksum?</current-instruction>",
        5,
      );
      const { plans, sources, write } = keepingWrite();
      const compaction = args(conversationId, history, {
        mode,
        pendingMessages: [
          { message: instruction, provenance: { authority: "instruction" } },
        ],
      });

      const result = await compactWithPreparedSummary(
        compaction,
        async () => ({ summary: SUMMARY }),
        write,
      );

      expect(result).toEqual({ compacted: true });
      expect(sources).toEqual(["summary"]);
      const [plan] = plans;
      const messages = plan!.entries.map((entry) => entry.message);
      expect(messages).not.toContainEqual(instruction);
      expect(plan!.replacement.data.replacementHistory).toHaveLength(
        messages.length,
      );
      expect(plan!.replacement.data.details.replacementInputTokens).toBe(
        estimateReplacementTokens([...messages, instruction], MODEL_ID),
      );
      // At Turn start, a new instruction keeps the earlier asks.
      expect(
        messages.some((message) =>
          JSON.stringify(message).includes("Find build 7421."),
        ),
      ).toBe(mode === "blocking");

      // Main's History holds the instruction last at Turn start, and before
      // the summary mid-Turn.
      await compat__writeCompactionPlan(compaction)(
        testApp(),
        conversationId,
        plan!,
        "summary",
      );
      const projection = await loadConversationProjection(testApp(), {
        conversationId,
      });
      expect(projection.messages).toEqual(
        mode === "blocking"
          ? [...messages, instruction]
          : [instruction, ...messages],
      );
    },
  );

  it("counts the pending messages of a swap and leaves them out, and main's write puts them last", async () => {
    const conversationId = "local:web:compaction-write-pending-swap";
    const history = turn(OVERSIZED_TEXT);
    const committed = await commitMessages(testApp(), {
      conversationId,
      messages: history,
    });
    await testApp().stores.events.append(conversationId, [
      {
        createdAtMs: Date.now(),
        data: {
          type: "compaction_prepared",
          markSeq: committed.committedSeq,
          historyVersion: committed.historyVersion,
          modelId: MODEL_ID,
          outcome: "ready",
          summary: SUMMARY,
        },
      },
    ]);
    const instruction = user(
      "<current-instruction>And the checksum?</current-instruction>",
      5,
    );
    const { plans, sources, write } = keepingWrite();
    // Mid-Turn, as a swap puts the pending messages last in either mode.
    const compaction = args(conversationId, history, {
      mode: "active",
      pendingMessages: [
        { message: instruction, provenance: { authority: "instruction" } },
      ],
    });

    await compactWithPreparedSummary(
      compaction,
      async () => ({ summary: "Unused." }),
      write,
    );

    expect(sources).toEqual(["swap"]);
    const [plan] = plans;
    expect(plan!.replacement.data.summary).toBe(SUMMARY);
    const messages = plan!.entries.map((entry) => entry.message);
    expect(messages).not.toContainEqual(instruction);
    expect(plan!.replacement.data.details.replacementInputTokens).toBe(
      estimateReplacementTokens([...messages, instruction], MODEL_ID),
    );

    await compat__writeCompactionPlan(compaction)(
      testApp(),
      conversationId,
      plan!,
      "swap",
    );
    const projection = await loadConversationProjection(testApp(), {
      conversationId,
    });
    expect(projection.messages).toEqual([...messages, instruction]);
  });

  it("reads core's agent history as main's committed history", async () => {
    const conversationId = "local:web:compaction-write-core-history";
    await commitMessages(testApp(), {
      conversationId,
      messages: turn("checksum 1f"),
    });
    const projection = await loadConversationProjection(testApp(), {
      conversationId,
    });
    await testApp().stores.events.replaceHistory(conversationId, {
      createdAtMs: Date.now(),
      data: {
        type: "compaction",
        modelId: MODEL_ID,
        summary: SUMMARY,
        replacementHistory: [
          {
            item: historyItemFromPiMessage(user(SUMMARY, 5), contextProvenance),
          },
          {
            item: historyItemFromPiMessage(projection.messages[0]!, {
              authority: "instruction",
            }),
            sourceEventSeq: projection.seqs[0]!,
          },
        ],
      },
    });
    const replaced = await loadConversationProjection(testApp(), {
      conversationId,
    });
    await commitMessages(testApp(), {
      conversationId,
      messages: [
        ...replaced.messages,
        user("<current-instruction>And the checksum?</current-instruction>", 6),
        assistant("It is 1f.", 7),
      ],
    });

    const core = await loadAgentHistory(
      { executor: testApp().sql },
      conversationId,
    );
    const { replacementSeq: _replacementSeq, ...main } =
      await loadConversationProjection(testApp(), { conversationId });

    expect(committedHistoryFromAgentHistory(core.entries)).toEqual(main);
    expect(main.messages).toHaveLength(4);
  });
});
