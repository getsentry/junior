// A refused model request, with a refusal fallback model.
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import type { ModelClient } from "@/core/model/client";
import { runStep, type StepInput } from "@/core/turn/step";
import type { StepFact } from "@/core/turn/step-facts";
import {
  createAssistantMessage,
  fakeModelClient,
} from "../../../fixtures/model-stream";
import { engineLogger } from "@/turn-steps/engine-context";
import { engineTracer } from "@/turn-steps/tracer";

const user: Message = { role: "user", content: "hi", timestamp: 0 };

const refused: AssistantMessage = {
  ...createAssistantMessage({ type: "error", errorMessage: "refused" }),
  rawStopReason: "refusal",
  usage: {
    input: 100,
    output: 5,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 105,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
};
const answer = createAssistantMessage({ type: "text", text: "hello" });

// A step on `test-model`, with `fallback-model` for refusals, that records
// the model of each request.
function refusalStep(
  replies: AssistantMessage[],
  facts: StepFact[],
): { input: StepInput<unknown>; models: string[] } {
  const base = fakeModelClient(
    replies.map((message) => ({ type: "message", message })),
  );
  const models: string[] = [];
  const client: ModelClient = {
    complete: (request, signal) => {
      models.push(request.model.id);
      return base.complete(request, signal);
    },
  };
  const input: StepInput<unknown> = {
    history: [user],
    request: () =>
      Promise.resolve({
        systemPrompt: "You are Junior.",
        messages: [user],
        model: {
          id: "test-model",
          reasoning: "none",
          recordContent: false,
          refusalFallbackId: "fallback-model",
        },
        newMessages: [],
      }),
    client,
    log: engineLogger,
    tracer: engineTracer,
    tools: [],
    session: "conversation-1",
    replay: false,
    skipDanglingToolCalls: false,
    signal: new AbortController().signal,
    deadlineAtMs: Number.MAX_SAFE_INTEGER,
    afterReply: () => Promise.resolve([]),
    onSilentEnd: () => Promise.resolve(undefined),
    facts,
  };
  return { input, models };
}

describe("runStep after a refusal", () => {
  it("tries a refused request once on the fallback model and keeps it for the Turn", async () => {
    const { input, models } = refusalStep([refused, answer], []);

    const { result, dropped, facts } = await runStep(input);

    expect(models).toEqual(["test-model", "fallback-model"]);
    expect(result).toEqual({ outcome: "completed", messages: [answer] });
    expect(dropped).toEqual([refused]);
    expect(facts).toEqual([
      { kind: "refusal_fallback", modelId: "fallback-model" },
    ]);
  });

  it("sends a later step of the Turn to the fallback model at once", async () => {
    const { input, models } = refusalStep(
      [answer],
      [{ kind: "refusal_fallback", modelId: "fallback-model" }],
    );

    const { result, facts } = await runStep(input);

    expect(models).toEqual(["fallback-model"]);
    expect(result).toEqual({ outcome: "completed", messages: [answer] });
    expect(facts).toEqual([]);
  });
});
