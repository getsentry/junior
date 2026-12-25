import { describe, expect, it } from "vitest";
import { McpToolError } from "@/chat/mcp/errors";
import { OAuthProviderError } from "@/chat/oauth-response";
import { ModelRequestError, type ModelFailure } from "@/core/model/failure";
import { TurnFailedError } from "@/core/turn/failure";
import { reportStepFailure } from "@/turn-steps/step-telemetry";
import { useLogRecords } from "../../fixtures/logging";
import { createAssistantMessage } from "../../fixtures/model-stream";
import { useSentryCapture } from "../../fixtures/sentry";

const { events } = useSentryCapture();
const BOT = { reasoningLevel: "medium" } as const;
const records = useLogRecords();

function recordNamed(eventName: string) {
  return records.find((record) => record.eventName === eventName);
}

describe("the host's names for core's failure reports", () => {
  it("names a step error main's failed work", () => {
    const error = new Error("The tools could not be built");

    const reference = reportStepFailure(
      {
        kind: "step_error",
        error,
        turnId: "turn-1",
        elapsedMs: 120,
      },
      BOT,
    );

    expect(recordNamed("conversation.work.failed")?.attributes).toMatchObject({
      "app.worker.elapsed_ms": 120,
      "exception.message": "The tools could not be built",
    });
    expect(events.map((event) => event.event_id)).toEqual([reference]);
  });

  it("names used-up attempts main's last retry and failed Turn, each with its own error", () => {
    const reference = reportStepFailure(
      {
        kind: "attempts_exhausted",
        threadId: "conversation-1",
        turnId: "turn-1",
        attempts: 4,
      },
      BOT,
    );

    expect(
      recordNamed("conversation.work.retry.exhausted")?.attributes,
    ).toMatchObject({ "app.run.id": "turn-1", "app.worker.retry_count": 4 });
    expect(
      recordNamed("conversation.turn.agent_run_failed")?.attributes,
    ).toMatchObject({
      "app.conversation_id": "conversation-1",
      "app.run_id": "turn-1",
      "app.turn_id": "turn-1",
    });
    expect(events).toHaveLength(2);
    expect(events[1]?.event_id).toBe(reference);
  });

  it("names a host's TurnFailedError main's failed agent run", () => {
    const error = new TurnFailedError("The prompt could not be built", {
      failureCode: "step_failed",
      failureReason: "empty_output",
    });

    const reference = reportStepFailure(
      {
        kind: "host_failed",
        error,
        turnId: "turn-1",
      },
      BOT,
    );

    expect(
      recordNamed("agent.turn.execution.failed")?.attributes,
    ).toMatchObject({
      "app.ai.execution_failure_reason": "agent_run_failed",
      "app.ai.failure_reason": "empty_output",
    });
    expect(events.map((event) => event.event_id)).toEqual([reference]);
  });

  it("names a model failure main's provider error", () => {
    const failure: ModelFailure = {
      kind: "invalid_request",
      message: "Invalid request",
      retryable: false,
      status: 400,
    };

    const reference = reportStepFailure(
      {
        kind: "model_failed",
        error: new ModelRequestError(failure),
        turnId: "turn-1",
        failure,
        messages: [
          createAssistantMessage({
            type: "toolCall",
            name: "lookup",
            arguments: {},
          }),
          {
            role: "toolResult",
            toolCallId: "lookup-call",
            toolName: "lookup",
            content: [{ type: "text", text: "Found." }],
            isError: false,
            timestamp: 0,
          },
          createAssistantMessage({
            type: "error",
            errorMessage: "Bad request",
          }),
        ],
      },
      BOT,
    );

    expect(recordNamed("agent.turn.provider_error")?.attributes).toMatchObject({
      "app.ai.provider_error.kind": "invalid_request",
      "app.ai.provider_error.retryable": false,
      "app.ai.provider_error.status": 400,
      "app.ai.failure_reason": "invalid_request",
      "app.ai.outcome": "provider_error",
      "app.ai.assistant_messages": 2,
      "app.ai.tool_call_count": 1,
      "app.ai.tool_results": 1,
      "app.ai.tool_error_results": 0,
      "app.ai.used_primary_text": false,
      "gen_ai.request.reasoning.level": BOT.reasoningLevel,
      "gen_ai.response.finish_reasons": ["error"],
    });
    expect(events.map((event) => event.event_id)).toEqual([reference]);
  });

  it("names a tool call's throw main's failed tool call", () => {
    const reference = reportStepFailure(
      {
        kind: "tool_failed",
        error: new Error("The lookup broke"),
        toolName: "lookup",
        callId: "call-1",
      },
      BOT,
    );

    expect(recordNamed("agent.tool_call.failed")?.attributes).toMatchObject({
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": "lookup",
      "gen_ai.tool.call.id": "call-1",
      "error.type": "Error",
    });
    expect(events.map((event) => event.event_id)).toEqual([reference]);
  });

  it("reports only safe OAuth provider diagnostics", () => {
    const safeAttributes = {
      "app.credential.provider": "sentry",
      "app.oauth.error.phase": "token_refresh",
      "http.response.status_code": 503,
      "server.address": "sentry.io",
    };

    reportStepFailure(
      {
        kind: "tool_failed",
        error: new OAuthProviderError({
          phase: "token_refresh",
          provider: "sentry",
          resourceHost: "sentry.io",
          status: 503,
        }),
        toolName: "bash",
        callId: "call-1",
      },
      BOT,
    );

    expect(recordNamed("agent.tool_call.failed")?.attributes).toMatchObject({
      ...safeAttributes,
      "exception.message": "OAuth provider token refresh failed",
    });
    expect(events[0]?.extra).toEqual(expect.objectContaining(safeAttributes));
  });

  it("does not report an expected tool failure", () => {
    const reference = reportStepFailure(
      {
        kind: "tool_failed",
        error: new McpToolError("The record is gone"),
        toolName: "lookup",
        callId: "call-1",
      },
      BOT,
    );

    expect(reference).toBeUndefined();
    expect(events).toEqual([]);
  });
});
