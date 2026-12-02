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
} from "@/chat/agent/context-summary";
import {
  readAgentHistory,
  withAgentRequest,
  writeAgentHistory,
  type AgentRequestStreamFn,
} from "@/chat/pi/agent-history";
import type { RequestPrefix } from "@/core/prompt/system-messages";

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

const LOOP_CONFIG_KEYS = new Set([
  "afterToolCall",
  "beforeToolCall",
  "convertToLlm",
  "getApiKey",
  "getFollowUpMessages",
  "getSteeringMessages",
  "model",
  "prepareNextTurn",
  "signal",
  "toolExecution",
  "transformContext",
]);

/** A stream function that answers each call with the next message. */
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

const PREFIX: RequestPrefix = {
  sections: { identity: "You are a helper." },
  tools: [
    {
      name: "lookup",
      description: "Look up a record.",
      parameters: Type.Object({ id: Type.String() }),
    },
  ],
};

/** An agent wired like Junior's: its stream gets Junior's own request. */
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
    streamFn: withAgentRequest(streamFn, () => PREFIX),
    thinkingBudgets: { low: 1_024 },
    initialState: { model, systemPrompt, thinkingLevel: "low", tools },
  });
}

describe("context summary", () => {
  it("builds the request that the Pi agent loop sends", async () => {
    const { calls, streamFn } = replies([
      assistant([{ type: "text", text: "Done." }]),
    ]);
    const agent = createAgent(streamFn);
    // Capability sections before the first assistant message fold into the
    // system prompt. The summary request must fold them the same way.
    agent.state.messages = writeAgentHistory(agent.state.messages, [
      {
        role: "system",
        content: "",
        sections: { skills: "<skills>a</skills>" },
        timestamp: 0,
      },
    ]);
    await agent.prompt("Fix the failing check.");

    const request = await buildAgentModelRequest(
      agent,
      PREFIX,
      readAgentHistory(agent.state.messages).slice(0, -1),
    );

    expect(request.model).toBe(model);
    expect(request.context).toEqual(calls[0]!.context);
    expect(request.context.messages.map(({ role }) => role)).toEqual(["user"]);
    // Pi passes its whole loop config as options. Providers read only the
    // request fields, so compare those and skip the loop hooks.
    const requestOptions = (options: SimpleStreamOptions) =>
      Object.fromEntries(
        Object.entries(options).filter(
          ([key, value]) => value !== undefined && !LOOP_CONFIG_KEYS.has(key),
        ),
      );
    expect(requestOptions(request.options)).toEqual(
      requestOptions(calls[0]!.options),
    );
    expect(request.options.reasoning).toBe("low");
  });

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
    const request = await buildAgentModelRequest(
      createAgent(streamFn),
      PREFIX,
      [{ role: "user", content: "Fix the failing check.", timestamp: 0 }],
    );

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
    const request = await buildAgentModelRequest(
      createAgent(streamFn),
      PREFIX,
      [{ role: "user", content: "Fix the failing check.", timestamp: 0 }],
    );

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
