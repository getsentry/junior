import { describe, expect, it, onTestFinished } from "vitest";
import { logAudit, logInfo, logWarn, withLogContext } from "@/chat/logging";
import * as Sentry from "@/chat/sentry";
import { configureTestLogging, useLogRecords } from "../../fixtures/logging";
import { useSentryCapture } from "../../fixtures/sentry";

const sentry = useSentryCapture();
const records = useLogRecords();

describe("structured log events", () => {
  it("inherits bound context and leaves trace ids to the SDK", async () => {
    const span = await Sentry.startSpan(
      { name: "test", op: "test" },
      async (active) => {
        await withLogContext(
          {
            conversationId: "conversation-123",
            runId: "run-123",
          },
          async () => {
            logWarn("agent.turn.empty_output.exhausted", {
              "app.ai.empty_output.attempt": 1,
            });
          },
        );
        return Sentry.spanToJSON(active);
      },
    );

    expect(records).toEqual([
      expect.objectContaining({
        body: "agent.turn.empty_output.exhausted",
        eventName: "agent.turn.empty_output.exhausted",
        level: "warn",
        attributes: expect.objectContaining({
          "app.ai.empty_output.attempt": 1,
          "app.run.id": "run-123",
          "event.name": "agent.turn.empty_output.exhausted",
          "gen_ai.conversation.id": "conversation-123",
        }),
      }),
    ]);
    const attributes = sentry.logs[0]?.attributes;
    expect(attributes).toMatchObject({
      "sentry.trace.parent_span_id": span.span_id,
    });
    expect(attributes).not.toHaveProperty("span_id");
    expect(attributes).not.toHaveProperty("trace_id");
  });

  it("sends audit events to Sentry in production but not other info events", () => {
    onTestFinished(() => configureTestLogging());
    configureTestLogging({ SENTRY_ENVIRONMENT: "production" });

    logInfo("sandbox.egress.upstream.requested", {
      "app.grant.access": "read",
    });
    logAudit("sandbox.egress.upstream.requested", {
      "app.grant.access": "write",
    });

    expect(sentry.logs).toEqual([
      expect.objectContaining({
        message: "sandbox.egress.upstream.requested",
        attributes: expect.objectContaining({
          "app.grant.access": "write",
          "app.log.audit": true,
        }),
      }),
    ]);
  });

  it("rejects non-namespaced application event names", () => {
    // @ts-expect-error LogEventName rejects it; this checks the runtime guard.
    expect(() => logWarn("agent_turn_failed")).toThrow(
      "use lowercase dot-delimited namespaces",
    );
  });
});
