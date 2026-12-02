import { type HistoryReplacement } from "@/core/history/items";
import { Agent } from "@earendil-works/pi-agent-core";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Context,
  type SystemMessage,
} from "@earendil-works/pi-ai";
import { Type } from "@sinclair/typebox";
import { describe, expect, it, vi } from "vitest";
import { buildAgentModelRequest } from "@/chat/agent/context-summary";
import { readChatConfig } from "@/chat/config";
import { getGatewayApiKey } from "@/chat/pi/client";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import {
  agentRequestPrefix,
  processBackgroundCompaction,
  requestBackgroundCompaction,
} from "@/chat/services/background-compaction";
import type { BackgroundCompactionMessage } from "@/chat/services/background-compaction-queue";
import { getAgentBackgroundCompactionMarkTokens } from "@/chat/services/context-budget";
import { openConversationProjection } from "@/chat/conversations/projection";
import { contextProvenance } from "@/chat/conversations/provenance";
import { historyItemFromPiMessage } from "@/core/history/items";
import type { PiMessage } from "@/chat/pi/messages";
import {
  readAgentHistory,
  writeAgentHistory,
  type AgentRequestStreamFn,
} from "@/chat/pi/agent-history";
import { requestAfterLastReply } from "@/turn-steps/background-compaction";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const CONVERSATION_ID = "local:web:background-compaction";

function userMessage(text: string, timestamp: number) {
  return {
    type: "user_message" as const,
    provenance: contextProvenance,
    content: [{ type: "text" as const, text }],
    timestamp,
  };
}

function compaction(summary: string): HistoryReplacement {
  return {
    createdAtMs: 10,
    data: {
      type: "compaction",
      modelId: "test/model",
      replacementHistory: [{ item: userMessage(summary, 10) }],
    },
  };
}

describe("background compaction events", () => {
  it("round-trips bookkeeping events without adding model context", async () => {
    const events = testApp().stores.events;
    await events.append(CONVERSATION_ID, [
      { createdAtMs: 1, data: userMessage("Remember the blue option.", 1) },
      {
        createdAtMs: 2,
        data: {
          type: "compaction_requested",
          markSeq: 0,
          historyVersion: 0,
          modelId: "test/model",
        },
      },
      {
        createdAtMs: 3,
        data: {
          type: "compaction_prepared",
          markSeq: 0,
          historyVersion: 0,
          modelId: "test/model",
          outcome: "ready",
          summary: "The person picked the blue option.",
        },
      },
      {
        createdAtMs: 4,
        data: {
          type: "compaction_prepared",
          markSeq: 0,
          historyVersion: 0,
          modelId: "test/model",
          outcome: "failed",
          errorType: "timeout",
        },
      },
    ]);

    const history = await events.loadCurrentHistory(CONVERSATION_ID);
    expect(history.slice(1).map((event) => event.data)).toEqual([
      {
        type: "compaction_requested",
        markSeq: 0,
        historyVersion: 0,
        modelId: "test/model",
      },
      {
        type: "compaction_prepared",
        markSeq: 0,
        historyVersion: 0,
        modelId: "test/model",
        outcome: "ready",
        summary: "The person picked the blue option.",
      },
      {
        type: "compaction_prepared",
        markSeq: 0,
        historyVersion: 0,
        modelId: "test/model",
        outcome: "failed",
        errorType: "timeout",
      },
    ]);

    const projection = await openConversationProjection(testApp(), {
      conversationId: CONVERSATION_ID,
    });
    expect(projection.messages).toEqual([
      {
        role: "user",
        content: [{ type: "text", text: "Remember the blue option." }],
        timestamp: 1,
      },
    ]);
  });

  it("writes nothing when the expected history version is stale", async () => {
    const events = testApp().stores.events;
    await events.append(CONVERSATION_ID, [
      { createdAtMs: 1, data: userMessage("First question.", 1) },
    ]);
    const replaced = await events.replaceHistory(
      CONVERSATION_ID,
      compaction("Foreground summary."),
    );

    // A summary prepared for version 0 must not replace version 1.
    await expect(
      events.replaceHistory(CONVERSATION_ID, compaction("Stale summary."), {
        expectedHistoryVersion: 0,
      }),
    ).resolves.toEqual({ status: "conflict", historyVersion: 1 });
    const afterConflict = await events.loadHistory(CONVERSATION_ID);
    expect(afterConflict).toHaveLength(2);
    // The result names the seq of the replacement event.
    expect(replaced).toEqual({
      status: "replaced",
      historyVersion: 1,
      seq: afterConflict[1]!.seq,
    });

    await expect(
      events.replaceHistory(CONVERSATION_ID, compaction("Fresh summary."), {
        expectedHistoryVersion: 1,
      }),
    ).resolves.toEqual({
      status: "replaced",
      historyVersion: 2,
      seq: afterConflict[1]!.seq + 1,
    });
    const projection = await openConversationProjection(testApp(), {
      conversationId: CONVERSATION_ID,
    });
    expect(projection.messages).toMatchObject([
      { role: "user", content: [{ type: "text", text: "Fresh summary." }] },
    ]);
  });
});

const MODEL_ID = readChatConfig(process.env).bot.modelId;

function assistant(text: string, input = 0, costUsd = 0): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "anthropic-messages",
    provider: "vercel-ai-gateway",
    model: MODEL_ID,
    usage: {
      input,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: input,
      cost: {
        input: 0,
        output: costUsd,
        cacheRead: 0,
        cacheWrite: 0,
        total: costUsd,
      },
    },
    stopReason: "stop",
    timestamp: 0,
  };
}

/**
 * A model stream that answers each call with the next text, at $0.001. An
 * `{ error }` entry is a provider error with no cost.
 */
function replies(texts: Array<string | { error: string }>): {
  calls: Context[];
  streamFn: AgentRequestStreamFn;
} {
  const calls: Context[] = [];
  const streamFn: AgentRequestStreamFn = (_model, context) => {
    const reply = texts[calls.length]!;
    calls.push({ ...context, messages: [...context.messages] });
    const stream = createAssistantMessageEventStream();
    if (typeof reply !== "string") {
      const error: AssistantMessage = {
        ...assistant(""),
        stopReason: "error",
        errorMessage: reply.error,
      };
      queueMicrotask(() => {
        stream.push({ type: "error", reason: "error", error });
      });
      return stream;
    }
    const message = assistant(reply, 0, 0.001);
    queueMicrotask(() => {
      stream.push({ type: "start", partial: message });
      stream.push({ type: "done", reason: "stop", message });
    });
    return stream;
  };
  return { calls, streamFn };
}

function sectionsMessage(skills: string, timestamp: number): SystemMessage {
  return {
    role: "system",
    content: "",
    sections: { "available-skills": skills },
    timestamp,
  };
}

/** The live agent at the end of a Turn whose last request had this input. */
function liveAgent(inputSize: number, history: PiMessage[] = []): Agent {
  const agent = new Agent({
    getApiKey: getGatewayApiKey,
    sessionId: CONVERSATION_ID,
    streamFn: () => {
      throw new Error("The Turn is complete");
    },
    initialState: {
      model: resolveGatewayModel(MODEL_ID),
      systemPrompt: "You are Junior.",
      thinkingLevel: "low",
      tools: [
        {
          name: "lookup",
          label: "Lookup",
          description: "Look up a record.",
          parameters: Type.Object({ id: Type.String() }),
          execute: async () => ({ content: [], details: undefined }),
        },
      ],
    },
  });
  // The Turn seeds its history after Pi's leading system message.
  agent.state.messages = writeAgentHistory(agent.state.messages, [
    ...history,
    assistant("The blue option is ready.", inputSize),
  ]);
  return agent;
}

/** Complete a Turn and return the background jobs that it sent. */
async function completeTurn(
  agent: Agent,
): Promise<BackgroundCompactionMessage[]> {
  const sent: BackgroundCompactionMessage[] = [];
  await requestBackgroundCompaction(testApp(), {
    contextWindowTokens: testApp().config.bot.contextWindowTokens,
    history: readAgentHistory(agent.state.messages),
    prefix: () => agentRequestPrefix(agent),
    conversationId: CONVERSATION_ID,
    conversationPrivacy: "private",
    modelId: MODEL_ID,
    queue: { send: async (message) => void sent.push(message) },
  });
  return sent;
}

async function bookkeeping() {
  const history =
    await testApp().stores.events.loadCurrentHistory(CONVERSATION_ID);
  return history.flatMap((event) =>
    event.data.type === "compaction_requested" ||
    event.data.type === "compaction_prepared"
      ? [event.data]
      : [],
  );
}

describe("background compaction job", () => {
  it("prepares a summary with the request prefix of the last agent request", async () => {
    // Each Turn saves the capability sections that changed at its start.
    const history: PiMessage[] = [
      sectionsMessage("<available-skills>a</available-skills>", 1),
      {
        role: "user",
        content: [{ type: "text", text: "Remember the blue option." }],
        timestamp: 1,
      },
      assistant("The blue option is ready."),
      sectionsMessage("<available-skills>a, b</available-skills>", 2),
      {
        role: "user",
        content: [{ type: "text", text: "Pick a shade." }],
        timestamp: 2,
      },
    ];
    const stored = await testApp().stores.events.append(
      CONVERSATION_ID,
      history.map((message) => ({
        createdAtMs: message.timestamp,
        data: historyItemFromPiMessage(message, contextProvenance),
      })),
    );
    const mark = getAgentBackgroundCompactionMarkTokens(
      MODEL_ID,
      testApp().config.bot.contextWindowTokens,
    );

    await expect(completeTurn(liveAgent(mark - 1, history))).resolves.toEqual(
      [],
    );
    const agent = liveAgent(mark, history);
    const sent = await completeTurn(agent);
    expect(sent).toEqual([
      {
        conversationId: CONVERSATION_ID,
        historyVersion: 0,
        markSeq: stored.at(-1)!.seq,
      },
    ]);
    // A later model request waits for the pending request.
    await expect(completeTurn(liveAgent(mark, history))).resolves.toEqual([]);

    const model = replies(["<summary>The person picked blue.</summary>"]);
    await processBackgroundCompaction(testApp(), sent[0]!, {
      streamFn: model.streamFn,
    });

    // The provider reads the same system prompt and tools, so it can read
    // the cached prefix. Only the summary instruction is added.
    const expected = await buildAgentModelRequest(agent, history);
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]!.systemPrompt).toBe(expected.context.systemPrompt);
    expect(JSON.stringify(model.calls[0]!.tools)).toBe(
      JSON.stringify(expected.context.tools),
    );
    expect(model.calls[0]!.messages.slice(0, -1)).toEqual(
      expected.context.messages,
    );
    const request = {
      markSeq: stored.at(-1)!.seq,
      historyVersion: 0,
      modelId: MODEL_ID,
    };
    await expect(bookkeeping()).resolves.toEqual([
      { type: "compaction_requested", ...request },
      {
        type: "compaction_prepared",
        ...request,
        costUsd: 0.001,
        outcome: "ready",
        summary: "The person picked blue.",
      },
    ]);

    // A ready summary waits for the compaction threshold.
    await expect(completeTurn(liveAgent(mark))).resolves.toEqual([]);
    // A repeated delivery writes nothing.
    await processBackgroundCompaction(testApp(), sent[0]!, {
      streamFn: model.streamFn,
    });
    expect(model.calls).toHaveLength(1);
  });

  it("requests after a core Turn's last reply only when it calls no tools", async () => {
    const stored = await testApp().stores.events.append(CONVERSATION_ID, [
      { createdAtMs: 1, data: userMessage("Pick a shade.", 1) },
    ]);
    const mark = getAgentBackgroundCompactionMarkTokens(
      MODEL_ID,
      testApp().config.bot.contextWindowTokens,
    );
    const sent: BackgroundCompactionMessage[] = [];
    const deps = {
      app: testApp(),
      bot: testApp().config.bot,
      queue: {
        send: async (message: BackgroundCompactionMessage) =>
          void sent.push(message),
      },
    };
    const request = {
      baseSystemPrompt: "You are Junior.",
      tools: [],
      model: { id: MODEL_ID, reasoning: "none" as const, recordContent: false },
    };
    // A superseded Turn can end on a reply whose tool calls never ran.
    const callsTools: AssistantMessage = {
      ...assistant("", mark),
      content: [
        { type: "toolCall", id: "call-1", name: "send", arguments: {} },
      ],
      stopReason: "toolUse",
    };

    await requestAfterLastReply(deps, CONVERSATION_ID, {
      reply: callsTools,
      request,
    });
    expect(sent).toEqual([]);
    await requestAfterLastReply(deps, CONVERSATION_ID, {
      reply: assistant("Blue.", mark),
      request,
    });
    expect(sent).toEqual([
      {
        conversationId: CONVERSATION_ID,
        historyVersion: 0,
        markSeq: stored.at(-1)!.seq,
      },
    ]);
  });

  it("records a fixed failure label and stops after two failed attempts", async () => {
    const events = testApp().stores.events;
    await events.append(CONVERSATION_ID, [
      { createdAtMs: 1, data: userMessage("First question.", 1) },
    ]);
    const mark = getAgentBackgroundCompactionMarkTokens(
      MODEL_ID,
      testApp().config.bot.contextWindowTokens,
    );

    const [firstJob] = await completeTurn(liveAgent(mark));
    await processBackgroundCompaction(testApp(), firstJob!, {
      streamFn: replies(["No tags.", "Still no tags."]).streamFn,
    });
    await events.append(CONVERSATION_ID, [
      { createdAtMs: 2, data: userMessage("Second question.", 2) },
    ]);
    const [secondJob] = await completeTurn(liveAgent(mark));
    await processBackgroundCompaction(testApp(), secondJob!, {
      streamFn: replies(["No tags.", { error: "Internal server error" }])
        .streamFn,
    });
    await events.append(CONVERSATION_ID, [
      { createdAtMs: 3, data: userMessage("Third question.", 3) },
    ]);

    // The attempt check reads only compaction facts, not the full history.
    const loadCurrentHistory = vi.spyOn(events, "loadCurrentHistory");
    await expect(completeTurn(liveAgent(mark))).resolves.toEqual([]);
    expect(loadCurrentHistory).not.toHaveBeenCalled();
    loadCurrentHistory.mockRestore();
    const prepared = (await bookkeeping()).filter(
      (event) => event.type === "compaction_prepared",
    );
    // A failed nudge request keeps the cost of the first request.
    expect(prepared).toMatchObject([
      { outcome: "failed", errorType: "missing_summary", costUsd: 0.002 },
      { outcome: "failed", errorType: "provider_server", costUsd: 0.001 },
    ]);
  });

  it("keeps a ready summary for later Turns below the threshold", async () => {
    const events = testApp().stores.events;
    await events.append(CONVERSATION_ID, [
      { createdAtMs: 1, data: userMessage("First question.", 1) },
    ]);
    const mark = getAgentBackgroundCompactionMarkTokens(
      MODEL_ID,
      testApp().config.bot.contextWindowTokens,
    );
    const [job] = await completeTurn(liveAgent(mark));
    await processBackgroundCompaction(testApp(), job!, {
      streamFn: replies(["<summary>Earlier work.</summary>"]).streamFn,
    });

    // Later Turns at the mark stay below the threshold, so the summary is
    // not swapped in yet. They do not pay for another summary.
    for (const [seq, text] of [
      [2, "Second question."],
      [3, "Third question."],
    ] as const) {
      await events.append(CONVERSATION_ID, [
        { createdAtMs: seq, data: userMessage(text, seq) },
      ]);
      await expect(completeTurn(liveAgent(mark))).resolves.toEqual([]);
    }
    expect(
      (await bookkeeping()).filter(
        (event) => event.type === "compaction_requested",
      ),
    ).toHaveLength(1);
  });

  it("writes nothing when the history was replaced before the job ran", async () => {
    const events = testApp().stores.events;
    await events.append(CONVERSATION_ID, [
      { createdAtMs: 1, data: userMessage("First question.", 1) },
    ]);
    const [job] = await completeTurn(
      liveAgent(
        getAgentBackgroundCompactionMarkTokens(
          MODEL_ID,
          testApp().config.bot.contextWindowTokens,
        ),
      ),
    );
    await events.replaceHistory(CONVERSATION_ID, compaction("Foreground."));

    const model = replies(["<summary>Late.</summary>"]);
    await processBackgroundCompaction(testApp(), job!, {
      streamFn: model.streamFn,
    });

    expect(model.calls).toHaveLength(0);
    await expect(bookkeeping()).resolves.toEqual([]);
  });

  it("writes nothing when the history is replaced during the summary call", async () => {
    const events = testApp().stores.events;
    await events.append(CONVERSATION_ID, [
      { createdAtMs: 1, data: userMessage("First question.", 1) },
    ]);
    const [job] = await completeTurn(
      liveAgent(
        getAgentBackgroundCompactionMarkTokens(
          MODEL_ID,
          testApp().config.bot.contextWindowTokens,
        ),
      ),
    );
    const model = replies(["<summary>Late.</summary>"]);
    const streamFn: AgentRequestStreamFn = async (...args) => {
      await events.replaceHistory(CONVERSATION_ID, compaction("Foreground."));
      return await model.streamFn(...args);
    };

    await processBackgroundCompaction(testApp(), job!, { streamFn });

    expect(model.calls).toHaveLength(1);
    await expect(bookkeeping()).resolves.toEqual([]);
  });

  it("summarizes the replacement history when it keeps older messages", async () => {
    const events = testApp().stores.events;
    const [first] = await events.append(CONVERSATION_ID, [
      { createdAtMs: 1, data: userMessage("Remember the blue option.", 1) },
    ]);
    // The replacement keeps the first message, so that message keeps the
    // seq of its source event, which is older than the replacement event.
    await events.replaceHistory(CONVERSATION_ID, {
      createdAtMs: 10,
      data: {
        type: "compaction",
        modelId: MODEL_ID,
        replacementHistory: [
          {
            item: userMessage("Remember the blue option.", 1),
            sourceEventSeq: first!.seq,
          },
        ],
      },
    });
    const [replacement] = await events.loadCurrentHistory(CONVERSATION_ID);

    const [job] = await completeTurn(
      liveAgent(
        getAgentBackgroundCompactionMarkTokens(
          MODEL_ID,
          testApp().config.bot.contextWindowTokens,
        ),
      ),
    );
    expect(job).toEqual({
      conversationId: CONVERSATION_ID,
      historyVersion: 1,
      markSeq: replacement!.seq,
    });
    const model = replies(["<summary>The person picked blue.</summary>"]);
    await processBackgroundCompaction(testApp(), job!, {
      streamFn: model.streamFn,
    });

    expect(model.calls[0]!.messages[0]).toMatchObject({
      role: "user",
      content: [{ type: "text", text: "Remember the blue option." }],
    });
    await expect(bookkeeping()).resolves.toMatchObject([
      { type: "compaction_requested" },
      { type: "compaction_prepared", outcome: "ready" },
    ]);
  });
});
