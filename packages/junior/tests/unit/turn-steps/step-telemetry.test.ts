import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { registerLogRecordSink, type EmittedLogRecord } from "@/chat/logging";
import { McpToolError } from "@/chat/mcp/errors";
import * as Sentry from "@/chat/sentry";
import { ModelRequestError, type ModelFailure } from "@/core/model/failure";
import { TurnFailedError } from "@/core/turn/failure";
import { reportStepFailure } from "@/turn-steps/step-telemetry";

// Instrumentation: the host names each failure that core reports with main's
// event names and attributes, and returns the event id that the Turn stores.

const events: Sentry.ErrorEvent[] = [];
let records: EmittedLogRecord[] = [];
let unregister: () => void;
let client: ReturnType<typeof Sentry.init>;

beforeAll(() => {
  client = Sentry.init({
    dsn: "https://public@example.com/1",
    defaultIntegrations: false,
    beforeSend: (event) => {
      events.push(event);
      return null;
    },
    transport: () => ({
      send: async () => ({ statusCode: 200 }),
      flush: async () => true,
    }),
  });
});

afterAll(async () => {
  await client?.close();
});

beforeEach(() => {
  if (client) Sentry.setCurrentClient(client);
  events.length = 0;
  records = [];
  unregister = registerLogRecordSink((record) => records.push(record));
});

afterEach(() => {
  unregister();
});

function recordNamed(eventName: string) {
  return records.find((record) => record.eventName === eventName);
}

describe("the host's names for core's failure reports", () => {
  it("names a step error main's failed work", () => {
    const error = new Error("The tools could not be built");

    const reference = reportStepFailure({
      kind: "step_error",
      error,
      turnId: "turn-1",
      elapsedMs: 120,
    });

    expect(recordNamed("conversation.work.failed")?.attributes).toMatchObject({
      "app.worker.elapsed_ms": 120,
      "exception.message": "The tools could not be built",
    });
    expect(events.map((event) => event.event_id)).toEqual([reference]);
  });

  it("names used-up attempts main's last retry and failed Turn, each with its own error", () => {
    const reference = reportStepFailure({
      kind: "attempts_exhausted",
      conversationId: "conversation-1",
      turnId: "turn-1",
      attempts: 4,
    });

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
    // Sentry drops a second capture of one error, so both reach it.
    expect(events).toHaveLength(2);
    expect(events[1]?.event_id).toBe(reference);
  });

  it("names a host's TurnFailedError main's failed agent run", () => {
    const error = new TurnFailedError("The prompt could not be built", {
      failureCode: "agent_run_failed",
      failureReason: "empty_output",
    });

    const reference = reportStepFailure({
      kind: "host_failed",
      error,
      turnId: "turn-1",
    });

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

    const reference = reportStepFailure({
      kind: "model_failed",
      error: new ModelRequestError(failure),
      turnId: "turn-1",
      failure,
    });

    expect(recordNamed("agent.turn.provider_error")?.attributes).toMatchObject({
      "app.ai.provider_error.kind": "invalid_request",
      "app.ai.provider_error.retryable": false,
      "app.ai.provider_error.status": 400,
      "app.ai.failure_reason": "invalid_request",
    });
    expect(events.map((event) => event.event_id)).toEqual([reference]);
  });

  it("names a tool call's throw main's failed tool call", () => {
    const reference = reportStepFailure({
      kind: "tool_failed",
      error: new Error("The lookup broke"),
      toolName: "lookup",
      callId: "call-1",
    });

    expect(recordNamed("agent.tool_call.failed")?.attributes).toMatchObject({
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": "lookup",
      "gen_ai.tool.call.id": "call-1",
      "error.type": "Error",
    });
    expect(events.map((event) => event.event_id)).toEqual([reference]);
  });

  it("does not report an expected tool failure", () => {
    const reference = reportStepFailure({
      kind: "tool_failed",
      error: new McpToolError("The record is gone"),
      toolName: "lookup",
      callId: "call-1",
    });

    expect(reference).toBeUndefined();
    expect(events).toEqual([]);
  });
});
