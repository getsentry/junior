import { describe, expect, it, vi } from "vitest";
import { ToolActionReviewUnavailableError } from "@/chat/guardian/gate";
import { getInterruptionMarker } from "@/chat/interruption-marker";
import { createProviderError } from "@/chat/services/provider-error";
import {
  captureTurnFailure,
  finalizeFailedTurnReply,
  getTurnFailureReason,
} from "@/chat/services/turn-failure-response";
import type { AgentRunResult } from "@/chat/services/turn-result";
import { getAppContext } from "@/app/context";
import { useAppContext } from "../../fixtures/app-context";

useAppContext();

function providerErrorReply(args: {
  assistantMessageCount: number;
  errorMessage?: string;
  eventId?: string;
  providerError?: unknown;
  text: string;
}): AgentRunResult {
  return {
    text: args.text,
    diagnostics: {
      outcome: "provider_error",
      modelId: "test-model",
      assistantMessageCount: args.assistantMessageCount,
      toolCalls: [],
      toolResultCount: 0,
      toolErrorCount: 0,
      usedPrimaryText: false,
      ...(args.errorMessage ? { errorMessage: args.errorMessage } : undefined),
      ...(args.eventId ? { eventId: args.eventId } : undefined),
      ...(args.providerError
        ? { providerError: args.providerError }
        : undefined),
    },
  };
}

describe("finalizeFailedTurnReply", () => {
  it("never delivers synthesized error text without assistant messages", () => {
    const internalError = new Error("ECONNRESET at redis.js:42");

    const finalized = finalizeFailedTurnReply(getAppContext(), {
      reply: providerErrorReply({
        assistantMessageCount: 0,
        errorMessage: internalError.message,
        eventId: "evt_123",
        providerError: internalError,
        text: "Error: ECONNRESET at redis.js:42",
      }),
    });

    expect(finalized.text).not.toContain("ECONNRESET");
    expect(finalized.text).toContain("event_id=evt_123");
  });

  it("records structured provider failure telemetry without raw payloads", () => {
    const logException = vi.fn().mockReturnValue("evt_503");
    const providerError = createProviderError(
      '503 {"error":{"message":"Service temporarily unavailable"}}',
      { modelId: "xai/grok-4.5" },
    );

    const reported = captureTurnFailure(
      providerErrorReply({
        assistantMessageCount: 0,
        errorMessage: providerError.message,
        providerError,
        text: "",
      }),
      logException,
    );

    expect(reported.diagnostics.eventId).toBe("evt_503");
    const attributes = logException.mock.calls[0]?.[2];
    expect(attributes).toMatchObject({
      "app.ai.provider_error.kind": "server",
      "app.ai.provider_error.retryable": true,
      "app.ai.provider_error.status": 503,
      "app.ai.provider_error.summary": "503",
      "app.ai.failure_reason": "server",
      "gen_ai.request.model": "xai/grok-4.5",
    });
    expect(attributes).not.toHaveProperty("exception.message");
    expect(
      String(attributes?.["app.ai.provider_error.summary"] ?? ""),
    ).not.toContain("providerMetadata");
  });

  it("classifies empty execution failures without raw exception text", () => {
    const reply: AgentRunResult = {
      text: "",
      diagnostics: {
        outcome: "execution_failure",
        modelId: "test-model",
        assistantMessageCount: 0,
        toolCalls: [],
        toolResultCount: 0,
        toolErrorCount: 0,
        usedPrimaryText: false,
      },
    };

    expect(getTurnFailureReason(reply)).toBe("empty_output");
  });

  it("records a provider failure preserved inside a domain error", () => {
    const logException = vi.fn().mockReturnValue("evt_guardian");
    const providerError = createProviderError("No object generated", {
      kind: "invalid_response",
      modelId: "openai/gpt-6-luna",
    });
    const reviewError = new Error("Action review unavailable", {
      cause: providerError,
    });

    captureTurnFailure(
      providerErrorReply({
        assistantMessageCount: 0,
        providerError: reviewError,
        text: "",
      }),
      logException,
    );

    expect(logException.mock.calls[0]?.[2]).toMatchObject({
      "app.ai.provider_error.kind": "invalid_response",
      "app.ai.provider_error.retryable": false,
      "gen_ai.request.model": "openai/gpt-6-luna",
    });
  });

  it.each([
    {
      error: createProviderError("Blocked by the content policy"),
      explanation: "content policy",
    },
    {
      error: createProviderError("Context length exceeded"),
      explanation: "invalid",
    },
    {
      error: createProviderError(
        "Embedding provider returned invalid vectors",
        {
          kind: "invalid_response",
        },
      ),
      explanation: "invalid response",
    },
  ])(
    "explains terminal provider failures instead of calling them internal errors",
    ({ error, explanation }) => {
      const finalized = finalizeFailedTurnReply(getAppContext(), {
        reply: providerErrorReply({
          assistantMessageCount: 0,
          errorMessage: error.message,
          eventId: "evt_terminal",
          providerError: error,
          text: "",
        }),
      });

      expect(finalized.text).toContain(explanation);
      expect(finalized.text).toContain("event_id=evt_terminal");
      expect(finalized.text).not.toContain("internal error");
    },
  );

  // Each way an upstream model failure reaches a failed run.
  it.each([
    {
      name: "agent model outage",
      reply: providerErrorReply({
        assistantMessageCount: 1,
        providerError: createProviderError("503 Service Unavailable", {
          modelId: "anthropic/claude-opus-5.5",
        }),
        text: "",
      }),
      text: "Anthropic (claude-opus-5.5) is returning errors right now. This is an upstream provider problem, not something you did. Please try again shortly. Reference: `event_id=evt_1`.",
    },
    {
      name: "agent model outage after partial text",
      reply: providerErrorReply({
        assistantMessageCount: 1,
        providerError: createProviderError("socket hang up", {
          modelId: "anthropic/claude-opus-5.5",
        }),
        text: "Here is what I found so far",
      }),
      text: `Here is what I found so far${getInterruptionMarker()}\n\nAnthropic (claude-opus-5.5) cannot be reached right now. This is an upstream provider problem, not something you did. Please try again shortly. Reference: \`event_id=evt_1\`.`,
    },
    {
      name: "action review model outage",
      reply: providerErrorReply({
        assistantMessageCount: 1,
        providerError: new ToolActionReviewUnavailableError({
          cause: createProviderError(
            "Service temporarily unavailable. Please try again shortly.",
            { modelId: "openai/gpt-6-luna" },
          ),
        }),
        text: "",
      }),
      text: "OpenAI (gpt-6-luna, used for action review) is returning errors right now. This is an upstream provider problem, not something you did. Please try again shortly. Reference: `event_id=evt_1`.",
    },
    {
      name: "empty model response",
      reply: {
        text: "",
        diagnostics: {
          outcome: "execution_failure",
          modelId: "anthropic/claude-opus-5.5",
          assistantMessageCount: 1,
          toolCalls: [],
          toolResultCount: 0,
          toolErrorCount: 0,
          usedPrimaryText: false,
        },
      } satisfies AgentRunResult,
      text: "Anthropic (claude-opus-5.5) returned an invalid response. This is an upstream provider problem, not something you did. Please try again shortly. Reference: `event_id=evt_1`.",
    },
  ])("names the upstream provider for an $name", ({ reply, text }) => {
    const finalized = finalizeFailedTurnReply(getAppContext(), {
      reply: {
        ...reply,
        diagnostics: { ...reply.diagnostics, eventId: "evt_1" },
      },
    });

    expect(finalized.text).toBe(text);
  });

  it("delivers genuine model-authored partial text with the interruption marker", () => {
    const finalized = finalizeFailedTurnReply(getAppContext(), {
      reply: providerErrorReply({
        assistantMessageCount: 1,
        eventId: "evt_456",
        text: "Here is what I found so far",
      }),
    });

    expect(finalized.text).toBe(
      `Here is what I found so far${getInterruptionMarker()}`,
    );
  });
});
