import { describe, expect, it } from "vitest";
import { Agent, type StreamFn } from "@earendil-works/pi-agent-core";
import { isAssistantMessage } from "@/chat/pi/transcript";

type StreamResponse = Awaited<ReturnType<StreamFn>>;

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
  },
};

function assistantResponse(text = "done"): StreamResponse {
  const message = {
    role: "assistant" as const,
    api: "test",
    provider: "test",
    model: "test",
    usage,
    stopReason: "stop" as const,
    content: [{ type: "text" as const, text }],
    timestamp: Date.now(),
  };

  // @ts-expect-error non-overlapping boundary cast; rule forbids as-unknown-as chains
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: "done" as const };
    },
    result: async () => message,
  } as StreamResponse;
}

const testState = {
  systemPrompt: "System prompt",
  model: {
    id: "test",
    name: "test",
    api: "test",
    provider: "test",
    baseUrl: "",
    reasoning: false,
    input: [],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 0,
    maxTokens: 0,
  },
  thinkingLevel: "off" as const,
  tools: [],
};

describe("Pi Agent lifecycle", () => {
  it("converts turn_end listener exceptions into error turns", async () => {
    const listenerError = new Error("turn_end listener failed");
    const agent = new Agent({
      initialState: testState,
      streamFn: async () => assistantResponse(),
    });
    agent.subscribe(async (event) => {
      if (
        event.type === "turn_end" &&
        isAssistantMessage(event.message) &&
        event.message.stopReason !== "error"
      ) {
        throw listenerError;
      }
    });

    await expect(agent.prompt("hello")).resolves.toBeUndefined();

    expect(agent.state.messages.at(-1)).toMatchObject({
      role: "assistant",
      stopReason: "error",
      errorMessage: listenerError.message,
    });
  });
});
