import { Agent } from "@earendil-works/pi-agent-core";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Context,
  type Model,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";
import {
  buildAgentModelRequest,
  requestContextSummary,
} from "@/chat/compaction/context-summary";
import {
  withAgentRequest,
  type AgentRequestStreamFn,
} from "@/chat/pi/agent-history";

const model = {
  id: "anthropic/claude-test",
  api: "anthropic-messages",
  provider: "vercel-ai-gateway",
} as Model<"anthropic-messages">;

function assistant(
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"] = "stop",
  costUsd = 0,
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: {
        input: 0,
        output: costUsd,
        cacheRead: 0,
        cacheWrite: 0,
        total: costUsd,
      },
    },
    stopReason,
    timestamp: 0,
  };
}

type Call = { context: Context; options: SimpleStreamOptions };

function replies(messages: AssistantMessage[]): {
  calls: Call[];
  streamFn: AgentRequestStreamFn;
} {
  const calls: Call[] = [];
  const streamFn: AgentRequestStreamFn = (_model, context, options) => {
    const message = messages[calls.length]!;
    calls.push({
      context: { ...context, messages: [...context.messages] },
      options: options ?? {},
    });
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: "start", partial: message });
      stream.push({
        type: "done",
        reason: message.stopReason as "stop" | "length" | "toolUse",
        message,
      });
    });
    return stream;
  };
  return { calls, streamFn };
}

function createAgent(streamFn: AgentRequestStreamFn): Agent {
  const systemPrompt = "You are a helper.";
  const tools = [
    {
      name: "lookup",
      label: "Lookup",
      description: "Look up a record.",
      parameters: Type.Object({ id: Type.String() }),
      execute: async () => ({ content: [], details: undefined }),
    },
  ];
  return new Agent({
    getApiKey: () => "gateway-key",
    sessionId: "conversation-1",
    streamFn: withAgentRequest(streamFn, { systemPrompt, tools }),
    thinkingBudgets: { low: 1_024 },
    initialState: { model, systemPrompt, thinkingLevel: "low", tools },
  });
}

describe("context summary", () => {
  it("appends one instruction to the request and returns the summary", async () => {
    const { calls, streamFn } = replies([
      assistant(
        [
          { type: "thinking", thinking: "Collect the open work." },
          { type: "text", text: "<summary>\n## Goal\n- Fix CI\n</summary>" },
        ],
        "stop",
        0.25,
      ),
    ]);
    const request = await buildAgentModelRequest(createAgent(streamFn), [
      { role: "user", content: "Fix the failing check.", timestamp: 0 },
    ]);

    const summary = await requestContextSummary(request, streamFn);

    expect(summary).toEqual({ summary: "## Goal\n- Fix CI", costUsd: 0.25 });
    expect(calls).toHaveLength(1);
    const { context, options } = calls[0]!;
    expect(context.systemPrompt).toBe(request.context.systemPrompt);
    expect(context.tools).toEqual(request.context.tools);
    expect(context.messages.slice(0, -1)).toEqual(request.context.messages);
    expect(context.messages.at(-1)).toMatchObject({ role: "user" });
    expect(options).toMatchObject({
      reasoning: request.options.reasoning,
      sessionId: request.options.sessionId,
    });
  });

  it("nudges once and fails when no complete summary comes back", async () => {
    const { calls, streamFn } = replies([
      assistant(
        [
          {
            type: "toolCall",
            id: "call-1",
            name: "lookup",
            arguments: { id: "1" },
          },
        ],
        "toolUse",
        0.25,
      ),
      assistant([{ type: "text", text: "<summary>## Goal" }], "length", 0.5),
    ]);
    const request = await buildAgentModelRequest(createAgent(streamFn), [
      { role: "user", content: "Fix the failing check.", timestamp: 0 },
    ]);

    await expect(
      requestContextSummary(request, streamFn),
    ).rejects.toMatchObject({
      message: "Context summary failed: max_tokens",
      costUsd: 0.75,
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.context.messages.slice(0, -1)).toEqual(
      calls[0]!.context.messages,
    );
  });
});
