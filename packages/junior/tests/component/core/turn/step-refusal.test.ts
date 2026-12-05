// A refused model request, with a refusal fallback model.
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { runStep } from "@/core/turn/step";
import {
  createAssistantMessage,
  fakeModelClient,
} from "../../../fixtures/model-stream";
import { engineLogger } from "@/turn-steps/engine-context";
import { engineTracer } from "@/turn-steps/tracer";

const user: Message = { role: "user", content: "hi", timestamp: 0 };

describe("runStep after a refusal", () => {
  it("tries a refused request once on the fallback model and returns the refused reply", async () => {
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
    const base = fakeModelClient([
      { type: "message", message: refused },
      { type: "message", message: answer },
    ]);
    const models: string[] = [];
    const { result, refused: dropped } = await runStep({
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
      client: {
        complete: (request, signal) => {
          models.push(request.model.id);
          return base.complete(request, signal);
        },
      },
      log: engineLogger,
      tracer: engineTracer,
      tools: [],
      session: "conversation-1",
      replay: false,
      skipDanglingToolCalls: false,
      signal: new AbortController().signal,
      deadlineAtMs: Number.MAX_SAFE_INTEGER,
      afterReply: () => Promise.resolve([]),
    });

    expect(models).toEqual(["test-model", "fallback-model"]);
    expect(result).toEqual({ outcome: "completed", messages: [answer] });
    expect(dropped).toBe(refused);
  });
});
