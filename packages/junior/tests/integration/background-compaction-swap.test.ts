import { getAppContext } from "@/app/context";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  commitMessages,
  loadConversationProjection,
} from "@/chat/conversations/projection";
import type { PiMessage } from "@/chat/pi/messages";
import { buildTurnContextPrompt } from "@/chat/prompt";
import { renderCompactionSummary } from "@/chat/services/context-compaction";
import {
  compactWithPreparedSummary,
  writeCompactionPlan,
} from "@/chat/services/context-compaction-swap";
import { compactOnIdle } from "@/chat/cache-warming/idle-compaction";
import { getAgentBackgroundCompactionMarkTokens } from "@/chat/services/context-budget";
import {
  completeConversationWork,
  requestConversationWork,
  startConversationWork,
} from "@/chat/task-execution/store";
import { closeConversationFixture } from "../fixtures/conversation";

const MODEL_ID = "openai/gpt-5.4";
// Above the compaction threshold of the default 400k token window.
const OVERSIZED_TEXT = "x".repeat(1_600_000);
// Above the 360k threshold, below the 380k input limit.
const NEAR_LIMIT_TEXT = "x".repeat(1_480_000);
const LONG_LOG = Array.from(
  { length: 400 },
  (_, index) => `step ${index} checksum ${(index * 7_919).toString(16)}`,
).join("\n");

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

function toolResult(
  id: string,
  text: string,
  timestamp: number,
  isError = false,
): PiMessage {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: "bash",
    content: [{ type: "text", text }],
    isError,
    timestamp,
  } as PiMessage;
}

function system(sections: Record<string, string>, timestamp: number) {
  return { role: "system", content: "", sections, timestamp } as PiMessage;
}

function textOf(message: PiMessage): string {
  return (
    (message as { content?: Array<{ text?: string }> }).content
      ?.map((part) => part.text ?? "")
      .join("\n") ?? ""
  );
}

/** Commit an earlier Turn and a prepared summary that covers it. */
async function prepareSummary(
  conversationId: string,
  messages: PiMessage[],
  overrides: { historyVersion?: number } = {},
) {
  const committed = await commitMessages(getAppContext(), {
    conversationId,
    messages,
  });
  await getAppContext().stores.events.append(conversationId, [
    {
      createdAtMs: Date.now(),
      data: {
        type: "compaction_prepared",
        markSeq: committed.committedSeq,
        historyVersion: overrides.historyVersion ?? committed.historyVersion,
        modelId: MODEL_ID,
        outcome: "ready",
        summary: "The person asked for the deploy checksum of build 7421.",
      },
    },
  ]);
  return committed;
}

/** Commit history and a background summary request that is still running. */
async function requestSummary(
  conversationId: string,
  messages: PiMessage[],
  requestedAtMs = Date.now(),
) {
  const committed = await commitMessages(getAppContext(), {
    conversationId,
    messages,
  });
  await getAppContext().stores.events.append(conversationId, [
    {
      createdAtMs: requestedAtMs,
      data: {
        type: "compaction_requested",
        markSeq: committed.committedSeq,
        historyVersion: committed.historyVersion,
        modelId: MODEL_ID,
      },
    },
  ]);
  return committed;
}

const firstTurn = [
  user("<current-instruction>Find build 7421.</current-instruction>", 1),
  toolCall("call-1", 2),
  toolResult("call-1", OVERSIZED_TEXT, 3),
  assistant("Found build 7421.", 4),
];
const nearLimitTurn = [
  firstTurn[0]!,
  firstTurn[1]!,
  toolResult("call-1", NEAR_LIMIT_TEXT, 3),
  firstTurn[3]!,
];

describe("background compaction swap", () => {
  afterEach(closeConversationFixture);

  it("swaps a ready summary at Turn start and trims old tool results", async () => {
    const conversationId = "local:web:swap-turn-start";
    await prepareSummary(conversationId, firstTurn);
    // Two Turns after the mark: the first one's results get trimmed, the
    // latest one's stay whole.
    const afterMark = [
      user(
        "<current-instruction>Read the deploy log.</current-instruction>",
        5,
      ),
      toolCall("call-2", 6),
      toolResult("call-2", LONG_LOG, 7),
      toolResult("call-3", `failed: ${"e".repeat(3_000)}`, 7, true),
      assistant("Read it.", 8),
      user(
        "<current-instruction>And the rollback log?</current-instruction>",
        9,
      ),
      toolCall("call-4", 10),
      toolResult("call-4", LONG_LOG, 11),
      // A checkpoint can add context after the latest Turn's results.
      user("<runtime-turn-context>\nNew context.\n</runtime-turn-context>", 11),
      assistant("Read that too.", 12),
    ];
    const committed = await commitMessages(getAppContext(), {
      conversationId,
      messages: [...firstTurn, ...afterMark],
    });
    const prompt = user(
      "<current-instruction>What was the checksum?</current-instruction>",
      13,
    );
    const summarize = vi.fn(async () => ({ summary: "Unused." }));

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "blocking",
        modelId: MODEL_ID,
        pendingMessages: [
          { message: prompt, provenance: { authority: "instruction" } },
        ],
        piMessages: [...firstTurn, ...afterMark],
      },
      summarize,
      writeCompactionPlan,
    );

    expect(summarize).not.toHaveBeenCalled();
    expect(result.compacted).toBe(true);
    const messages = result.piMessages!;
    const texts = messages.map(textOf);
    expect(texts[0]).toBe(
      "<current-instruction>Find build 7421.</current-instruction>",
    );
    expect(texts[1]).toContain("deploy checksum of build 7421");
    expect(texts.join("\n")).not.toContain(OVERSIZED_TEXT.slice(0, 100));
    // Everything after the mark follows the summary, then the new prompt.
    expect(messages.slice(2, -1).map((message) => message.role)).toEqual(
      afterMark.map((message) => message.role),
    );
    expect(messages.at(-1)).toEqual(prompt);

    const oldResultSeq = committed.messageSeqs[firstTurn.length + 2]!;
    expect(texts[4]).toContain(
      `[Tool result cleared to save context: bash, ${LONG_LOG.length.toLocaleString("en-US")} chars. Full result: readConversationEvent({ seq: ${oldResultSeq} })`,
    );
    expect(texts[4]).toContain(LONG_LOG.slice(0, 500));
    expect(texts[4]).toContain(LONG_LOG.slice(-500));
    // Error results up to the cap and the latest Turn's results stay whole.
    expect(texts[5]).toBe(`failed: ${"e".repeat(3_000)}`);
    expect(texts[9]).toBe(LONG_LOG);
    // Every tool call keeps its paired result.
    expect(
      messages
        .filter((message) => message.role === "toolResult")
        .map((message) => (message as { toolCallId: string }).toolCallId),
    ).toEqual(["call-2", "call-3", "call-4"]);

    const projection = await loadConversationProjection(getAppContext(), {
      conversationId,
    });
    expect(projection.messages).toEqual(messages);
    expect(projection.seqs[4]).toBe(oldResultSeq);

    // A later commit, such as a resumed Turn, appends to the swapped history.
    const reply = assistant("The checksum is in the deploy log.", 14);
    await commitMessages(getAppContext(), {
      conversationId,
      messages: [...messages, reply],
    });
    expect(
      (await loadConversationProjection(getAppContext(), { conversationId }))
        .messages,
    ).toEqual([...messages, reply]);
  });

  it("drops capability section copies from the summarized Turn context", async () => {
    const conversationId = "local:web:swap-script-tools";
    // A Turn from before capability sections moved to system messages put a
    // copy in its Turn context.
    const sessionContext = buildTurnContextPrompt({
      runtime: { conversationId },
    })!.replace(
      "\n\n</runtime-turn-context>",
      "\n\n<script-tools>\ntools.a\n</script-tools>\n\n</runtime-turn-context>",
    );
    const summarized = [user(sessionContext, 1), ...firstTurn];
    await prepareSummary(conversationId, summarized);
    const kept = [
      user("<current-instruction>And the rollback?</current-instruction>", 7),
      assistant("Read that too.", 8),
    ];
    await commitMessages(getAppContext(), {
      conversationId,
      messages: [...summarized, ...kept],
    });

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "blocking",
        modelId: MODEL_ID,
        piMessages: [...summarized, ...kept],
      },
      vi.fn(),
      writeCompactionPlan,
    );

    expect(result.compacted).toBe(true);
    const context = textOf(result.piMessages![0]!);
    expect(context).toContain(`- gen_ai.conversation.id: ${conversationId}`);
    expect(context).not.toContain("<script-tools>");
  });

  it("swaps between model calls only above the threshold, without a summary call", async () => {
    const conversationId = "local:web:swap-active";
    const summarized = [
      ...firstTurn,
      system({ plan: "<plan>a</plan>", repo: "<repo>x</repo>" }, 4),
    ];
    await prepareSummary(conversationId, summarized);
    const instruction = user(
      "<current-instruction>Check the deploy.</current-instruction>",
      5,
    );
    // The model call that made this tool call saw the whole history. Its
    // usage does not count toward the replacement, which drops that history.
    const turn = [
      instruction,
      system({ plan: "<plan>b</plan>" }, 5),
      {
        ...toolCall("call-2", 6),
        usage: { input: 400_000, output: 20, totalTokens: 400_020 },
      } as PiMessage,
      toolResult("call-2", "ok", 7),
    ];
    await commitMessages(getAppContext(), {
      conversationId,
      messages: [...summarized, ...turn],
    });
    const summarize = vi.fn(async () => ({ summary: "Unused." }));
    const args = {
      app: getAppContext(),
      contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
      conversationId,
      mode: "active" as const,
      modelId: MODEL_ID,
      piMessages: [...summarized, ...turn],
    };

    const below = await compactWithPreparedSummary(
      { ...args, piMessages: [instruction] },
      summarize,
      writeCompactionPlan,
    );
    expect(below.compacted).toBe(false);

    const result = await compactWithPreparedSummary(
      args,
      summarize,
      writeCompactionPlan,
    );
    expect(summarize).not.toHaveBeenCalled();
    expect(result.compacted).toBe(true);
    // The summarized system state follows the summary. Kept system messages
    // stay in place.
    expect(result.piMessages!.slice(-5)).toEqual([
      system({ plan: "<plan>a</plan>", repo: "<repo>x</repo>" }, 4),
      ...turn,
    ]);

    // The next execution slice starts from the swapped history. The kept
    // tool call still holds usage of the old history, so it must not count.
    const next = await compactWithPreparedSummary(
      { ...args, mode: "blocking", piMessages: result.piMessages! },
      summarize,
      writeCompactionPlan,
    );
    expect(next.compacted).toBe(false);
    expect(summarize).not.toHaveBeenCalled();
  });

  it("keeps the history at Turn start below the threshold", async () => {
    const conversationId = "local:web:swap-turn-start-below";
    const earlier = [
      user("<current-instruction>Find build 7421.</current-instruction>", 1),
      assistant("Found build 7421.", 2),
    ];
    await prepareSummary(conversationId, earlier);
    const afterMark = [
      user(
        "<current-instruction>Read the deploy log.</current-instruction>",
        3,
      ),
      assistant("Read it.", 4),
    ];
    const committed = await commitMessages(getAppContext(), {
      conversationId,
      messages: [...earlier, ...afterMark],
    });
    const prompt = user(
      "<current-instruction>What was the checksum?</current-instruction>",
      5,
    );
    const summarize = vi.fn(async () => ({ summary: "Unused." }));

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "blocking",
        modelId: MODEL_ID,
        pendingMessages: [
          { message: prompt, provenance: { authority: "instruction" } },
        ],
        piMessages: [...earlier, ...afterMark],
      },
      summarize,
      writeCompactionPlan,
    );

    // A swap here would only rewrite the provider's prompt cache.
    expect(result.compacted).toBe(false);
    expect(summarize).not.toHaveBeenCalled();
    const events = getAppContext().stores.events;
    expect(await events.loadCurrentHistoryVersion(conversationId)).toBe(
      committed.historyVersion,
    );
    expect(
      (await loadConversationProjection(getAppContext(), { conversationId }))
        .messages,
    ).toEqual([...earlier, ...afterMark]);
  });

  it("defers to a running summary below the input limit, at Turn start and between model calls", async () => {
    const conversationId = "local:web:swap-defer";
    const committed = await requestSummary(conversationId, nearLimitTurn);
    const prompt = user(
      "<current-instruction>What was the checksum?</current-instruction>",
      5,
    );
    const summarize = vi.fn(async () => ({ summary: "Unused." }));
    const args = {
      contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
      conversationId,
      modelId: MODEL_ID,
      piMessages: nearLimitTurn,
    };

    const turnStart = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        ...args,
        mode: "blocking",
        pendingMessages: [
          { message: prompt, provenance: { authority: "instruction" } },
        ],
      },
      summarize,
      writeCompactionPlan,
    );
    const between = await compactWithPreparedSummary(
      { app: getAppContext(), ...args, mode: "active" },
      summarize,
      writeCompactionPlan,
    );

    // The next model call still fits, so the Turn goes on with the full
    // history until the summary is ready.
    expect(turnStart).toEqual({ compacted: false, reason: "deferred" });
    expect(between).toEqual({ compacted: false, reason: "deferred" });
    expect(summarize).not.toHaveBeenCalled();
    expect(
      await getAppContext().stores.events.loadCurrentHistoryVersion(
        conversationId,
      ),
    ).toBe(committed.historyVersion);
  });

  it("waits at the input limit for a running summary and swaps it in", async () => {
    const conversationId = "local:web:swap-wait";
    const committed = await requestSummary(conversationId, firstTurn);
    const ready = sleep(200).then(() =>
      getAppContext().stores.events.append(conversationId, [
        {
          createdAtMs: Date.now(),
          data: {
            type: "compaction_prepared",
            markSeq: committed.committedSeq,
            historyVersion: committed.historyVersion,
            modelId: MODEL_ID,
            outcome: "ready",
            summary: "The person asked for the deploy checksum of build 7421.",
          },
        },
      ]),
    );
    const summarize = vi.fn(async () => ({ summary: "Unused." }));

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "active",
        modelId: MODEL_ID,
        piMessages: firstTurn,
      },
      summarize,
      writeCompactionPlan,
    );
    await ready;

    expect(summarize).not.toHaveBeenCalled();
    expect(result.compacted).toBe(true);
    expect(result.piMessages!.map(textOf).join("\n")).toContain(
      "deploy checksum of build 7421",
    );
  });

  it("writes nothing when another replacement commits during the wait", async () => {
    const conversationId = "local:web:swap-wait-replaced";
    const committed = await requestSummary(conversationId, firstTurn);
    const events = getAppContext().stores.events;
    const replaced = sleep(200).then(() =>
      events.replaceHistory(conversationId, {
        createdAtMs: Date.now(),
        data: {
          type: "compaction",
          modelId: MODEL_ID,
          summary: "Other Turn.",
          replacementHistory: [],
        },
      }),
    );
    const summarize = vi.fn(async () => ({ summary: "Stale fallback." }));

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "active",
        modelId: MODEL_ID,
        piMessages: firstTurn,
      },
      summarize,
      writeCompactionPlan,
    );
    await replaced;

    expect(result).toEqual({ compacted: false, reason: "history_conflict" });
    expect(summarize).not.toHaveBeenCalled();
    expect(await events.loadCurrentHistoryVersion(conversationId)).toBe(
      committed.historyVersion + 1,
    );
  });

  it("runs the blocking summary when the wait for a running summary ends", async () => {
    const conversationId = "local:web:swap-wait-timeout";
    // The wait counts from the request, so less than a second is left.
    await requestSummary(conversationId, firstTurn, Date.now() - 44_500);
    const summarize = vi.fn(async () => ({ summary: "Fresh summary." }));

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "active",
        modelId: MODEL_ID,
        piMessages: firstTurn,
      },
      summarize,
      writeCompactionPlan,
    );

    expect(summarize).toHaveBeenCalledOnce();
    expect(result.piMessages!.map(textOf).join("\n")).toContain(
      "Fresh summary.",
    );
  });

  it("runs the blocking summary at once for a stale request below the input limit", async () => {
    const conversationId = "local:web:swap-stale-request";
    await requestSummary(conversationId, nearLimitTurn, Date.now() - 46_000);
    const summarize = vi.fn(async () => ({ summary: "Fresh summary." }));

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "blocking",
        modelId: MODEL_ID,
        piMessages: nearLimitTurn,
      },
      summarize,
      writeCompactionPlan,
    );

    expect(summarize).toHaveBeenCalledOnce();
    expect(result.compacted).toBe(true);
  });

  it("discards a summary of an older History version and runs the blocking compaction", async () => {
    const conversationId = "local:web:swap-discard-99";
    await prepareSummary(conversationId, firstTurn, { historyVersion: 99 });
    const summarize = vi.fn(async () => ({ summary: "Fresh summary." }));

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "blocking",
        modelId: MODEL_ID,
        piMessages: firstTurn,
      },
      summarize,
      writeCompactionPlan,
    );

    expect(summarize).toHaveBeenCalledOnce();
    expect(result.compacted).toBe(true);
    expect(result.piMessages!.map(textOf).join("\n")).toContain(
      "Fresh summary.",
    );
  });

  it("discards a summary when the kept history stays above the target", async () => {
    const conversationId = "local:web:swap-over-target";
    await prepareSummary(conversationId, firstTurn.slice(0, 1));
    await commitMessages(getAppContext(), {
      conversationId,
      messages: firstTurn,
    });
    const summarize = vi.fn(async () => ({ summary: "Fresh summary." }));

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "blocking",
        modelId: MODEL_ID,
        piMessages: firstTurn,
      },
      summarize,
      writeCompactionPlan,
    );

    // The oversized result is after the mark, and it is in the latest Turn.
    expect(summarize).toHaveBeenCalledOnce();
    expect(result.piMessages!.map(textOf).join("\n")).toContain(
      "Fresh summary.",
    );
  });

  it("counts the system prompt and tools toward the target", async () => {
    const conversationId = "local:web:swap-request-overhead";
    await prepareSummary(conversationId, firstTurn);
    const summarize = vi.fn(async () => ({ summary: "Fresh summary." }));

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "blocking",
        modelId: MODEL_ID,
        piMessages: firstTurn,
        // Above the 288k target of the default 400k token window.
        requestOverheadTokens: 300_000,
      },
      summarize,
      writeCompactionPlan,
    );

    expect(summarize).toHaveBeenCalledOnce();
    expect(result.compacted).toBe(true);
  });

  it("skips a summary when the kept context alone stays above the target", async () => {
    const conversationId = "local:web:compaction-kept-over-target";
    // Turn context that every replacement keeps, above the 288k target.
    const turn = [
      user(`<thread-context>${"t".repeat(1_200_000)}</thread-context>`, 1),
      user("<current-instruction>Check the deploy.</current-instruction>", 1),
      {
        ...toolCall("call-1", 2),
        usage: { input: 370_000, output: 20, totalTokens: 370_020 },
      } as PiMessage,
      toolResult("call-1", "ok", 3),
    ];
    await commitMessages(getAppContext(), { conversationId, messages: turn });
    const summarize = vi.fn(async () => ({ summary: "Fresh summary." }));

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "active",
        modelId: MODEL_ID,
        piMessages: turn,
      },
      summarize,
      writeCompactionPlan,
    );

    expect(result).toEqual({ compacted: false, reason: "over_target" });
    expect(summarize).not.toHaveBeenCalled();
    expect(
      (await loadConversationProjection(getAppContext(), { conversationId }))
        .messages,
    ).toEqual(turn);
  });

  it("skips a summary at Turn start when the system prompt and tools alone are at the input limit", async () => {
    const conversationId = "local:web:compaction-kept-at-input-limit";
    const context = [
      user("<runtime-turn-context>Slack</runtime-turn-context>", 1),
    ];
    await commitMessages(getAppContext(), {
      conversationId,
      messages: context,
    });
    const summarize = vi.fn(async () => ({ summary: "Fresh summary." }));

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "blocking",
        modelId: MODEL_ID,
        pendingMessages: [
          {
            message: user(
              "<current-instruction>What is the capital of France?</current-instruction>",
              2,
            ),
            provenance: { authority: "instruction" },
          },
        ],
        piMessages: context,
        // Above the 380k input limit of the default 400k token window.
        requestOverheadTokens: 381_000,
      },
      summarize,
      writeCompactionPlan,
    );

    // The model request still runs. The provider decides if it fits.
    expect(result).toEqual({ compacted: false, reason: "over_input_limit" });
    expect(summarize).not.toHaveBeenCalled();
    expect(
      (await loadConversationProjection(getAppContext(), { conversationId }))
        .messages,
    ).toEqual(context);
  });

  it("compacts again only at the input limit when the last compaction stayed above the threshold", async () => {
    const conversationId = "local:web:compaction-last-over-threshold";
    const summaryAt = Date.now();
    const history = (inputTokens: number) => [
      user("<current-instruction>Check the deploy.</current-instruction>", 1),
      user(renderCompactionSummary("Earlier work."), summaryAt),
      // The first model call after the summary measured the replacement.
      {
        ...toolCall("call-1", summaryAt + 1),
        usage: { input: inputTokens, output: 20, totalTokens: inputTokens },
      } as PiMessage,
      toolResult("call-1", "ok", summaryAt + 2),
    ];
    await commitMessages(getAppContext(), {
      conversationId,
      messages: history(370_000),
    });
    const summarize = vi.fn(async () => ({ summary: "Fresh summary." }));
    const args = {
      contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
      conversationId,
      mode: "active" as const,
      modelId: MODEL_ID,
    };

    const skipped = await compactWithPreparedSummary(
      { app: getAppContext(), ...args, piMessages: history(370_000) },
      summarize,
      writeCompactionPlan,
    );
    expect(skipped).toEqual({ compacted: false, reason: "over_target" });
    expect(summarize).not.toHaveBeenCalled();

    const atLimit = await compactWithPreparedSummary(
      { app: getAppContext(), ...args, piMessages: history(381_000) },
      summarize,
      writeCompactionPlan,
    );
    expect(atLimit.compacted).toBe(true);
    expect(summarize).toHaveBeenCalledOnce();
  });

  it("compacts above the threshold after a swap that kept agent history", async () => {
    const conversationId = "local:web:compaction-after-swap";
    const summaryAt = Date.now();
    // A swap keeps agent history from before its summary. A full compaction
    // can still drop it, so the first model call after the swap is no floor.
    const history = [
      user("<current-instruction>Check the deploy.</current-instruction>", 1),
      user(renderCompactionSummary("Earlier work."), summaryAt),
      toolCall("call-1", 2),
      toolResult("call-1", "carried", 3),
      {
        ...toolCall("call-2", summaryAt + 1),
        usage: { input: 370_000, output: 20, totalTokens: 370_020 },
      } as PiMessage,
      toolResult("call-2", "ok", summaryAt + 2),
    ];
    await commitMessages(getAppContext(), {
      conversationId,
      messages: history,
    });
    const summarize = vi.fn(async () => ({ summary: "Fresh summary." }));

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "active",
        modelId: MODEL_ID,
        piMessages: history,
      },
      summarize,
      writeCompactionPlan,
    );

    expect(result.compacted).toBe(true);
    expect(summarize).toHaveBeenCalledOnce();
  });

  it("discards a summary when another replacement commits first", async () => {
    const conversationId = "local:web:swap-conflict";
    const committed = await prepareSummary(conversationId, firstTurn);
    const events = getAppContext().stores.events;
    const replaceHistory = events.replaceHistory.bind(events);
    // Another Turn replaces the history between the check and the write.
    const spy = vi
      .spyOn(events, "replaceHistory")
      .mockImplementationOnce(async (id, replacement, options) => {
        await replaceHistory(id, {
          createdAtMs: Date.now(),
          data: {
            type: "compaction",
            modelId: MODEL_ID,
            summary: "Other Turn.",
            replacementHistory: [],
          },
        });
        return await replaceHistory(id, replacement, options);
      });

    // Oversized history, so a blocking fallback would summarize and write.
    const summarize = vi.fn(async () => ({ summary: "Stale fallback." }));

    const result = await compactWithPreparedSummary(
      {
        app: getAppContext(),
        contextWindowTokens: getAppContext().config.bot.contextWindowTokens,
        conversationId,
        mode: "blocking",
        modelId: MODEL_ID,
        piMessages: firstTurn,
      },
      summarize,
      writeCompactionPlan,
    );
    spy.mockRestore();

    expect(result.compacted).toBe(false);
    expect(summarize).not.toHaveBeenCalled();
    expect(await events.loadCurrentHistoryVersion(conversationId)).toBe(
      committed.historyVersion + 1,
    );
  });
});

describe("compaction on idle", () => {
  afterEach(closeConversationFixture);

  it("swaps the summary in only while no Run holds or waits for the Conversation", async () => {
    const conversationId = "local:web:swap-idle";
    const committed = await prepareSummary(conversationId, firstTurn);
    const idle = {
      app: getAppContext(),
      conversationId,
      modelId: MODEL_ID,
      prefixTokens: getAgentBackgroundCompactionMarkTokens(
        MODEL_ID,
        getAppContext().config.bot.contextWindowTokens,
      ),
      requestOverheadTokens: 0,
      choose: () => ({
        choice: "compact" as const,
        costs: { compact: 0, stop: 0, warm: 0 },
      }),
    };
    // The person returns: their work waits, then a Run takes the lease
    // before it reads history.
    await requestConversationWork(getAppContext(), {
      state: getAppContext().state,
      conversationId,
      destination: { platform: "local", conversationId },
    });
    expect((await compactOnIdle(idle))?.outcome).toBe("busy");
    const lease = await startConversationWork(getAppContext(), {
      state: getAppContext().state,
      conversationId,
    });
    if (lease.status !== "acquired") throw new Error("Expected work lease");

    expect((await compactOnIdle(idle))?.outcome).toBe("busy");
    const events = getAppContext().stores.events;
    expect(await events.loadCurrentHistoryVersion(conversationId)).toBe(
      committed.historyVersion,
    );

    await completeConversationWork(getAppContext(), {
      state: getAppContext().state,
      conversationId,
      leaseToken: lease.leaseToken,
    });
    expect((await compactOnIdle(idle))?.outcome).toBe("applied");
    expect(await events.loadCurrentHistoryVersion(conversationId)).toBe(
      committed.historyVersion + 1,
    );
  });
});
