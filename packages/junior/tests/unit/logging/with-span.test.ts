import { describe, expect, it } from "vitest";
import {
  getTracePropagationHeaders,
  setSpanAttributes,
  setSpanStatus,
  withSpan,
} from "@/chat/logging";
import * as Sentry from "@/chat/sentry";
import { useSentryCapture } from "../../fixtures/sentry";

const sentry = useSentryCapture();

function endedSpan(op: string) {
  return sentry.spans.find((span) => span.attributes?.["sentry.op"] === op);
}

describe("withSpan", () => {
  it("inherits parent log context attributes on child spans", async () => {
    await withSpan(
      "chat.reply",
      "chat.reply",
      {
        conversationId: "thread_123",
        runId: "run_123",
      },
      async () => {
        await withSpan(
          "chat.route_execution_profile",
          "chat.route_execution_profile",
          {
            modelId: "openai/gpt-4o-mini",
          },
          async () => {
            await withSpan(
              "chat anthropic/claude-haiku-4.5",
              "gen_ai.chat",
              {},
              async () => {},
              { "gen_ai.request.model": "anthropic/claude-haiku-4.5" },
            );
          },
        );
      },
    );

    expect(
      endedSpan("chat.reply")?.attributes?.["gen_ai.conversation.id"],
    ).toBe("thread_123");
    const inner = endedSpan("chat.route_execution_profile")?.attributes;
    expect(inner?.["gen_ai.conversation.id"]).toBe("thread_123");
    expect(inner?.["app.run.id"]).toBe("run_123");
    expect(inner?.["gen_ai.request.model"]).toBe("openai/gpt-4o-mini");
    // A span's own attribute wins over the bound one.
    expect(endedSpan("gen_ai.chat")?.attributes?.["gen_ai.request.model"]).toBe(
      "anthropic/claude-haiku-4.5",
    );
  });

  it("normalizes Pi toolUse finish reasons on span attributes", async () => {
    await withSpan(
      "chat openai/gpt-5.4",
      "gen_ai.chat",
      {},
      async () => {
        await withSpan("chat step", "gen_ai.step", {}, async () => {
          setSpanAttributes({ finishReason: "toolUse" });
        });
      },
      { "gen_ai.response.finish_reasons": ["toolUse"] },
    );

    expect(
      endedSpan("gen_ai.chat")?.attributes?.["gen_ai.response.finish_reasons"],
    ).toEqual(["tool_call"]);
    expect(
      endedSpan("gen_ai.step")?.attributes?.["gen_ai.response.finish_reasons"],
    ).toEqual(["tool_call"]);
  });

  it("sets error.type on the span that throws", async () => {
    await expect(
      withSpan("chat model", "gen_ai.chat", {}, async () => {
        throw new TypeError("bad response");
      }),
    ).rejects.toThrow("bad response");

    expect(endedSpan("gen_ai.chat")?.attributes?.["error.type"]).toBe(
      "TypeError",
    );
  });

  it("keeps an error.type that the callback set", async () => {
    await expect(
      withSpan(
        "POST slack.com/api/chat.postMessage",
        "http.client",
        {},
        (setAttributes) => {
          setAttributes({ "error.type": "rate_limited" });
          return Promise.reject(new Error("rate limited"));
        },
      ),
    ).rejects.toThrow("rate limited");

    expect(endedSpan("http.client")?.attributes?.["error.type"]).toBe(
      "rate_limited",
    );
  });

  it("sets status on the active Sentry span", () => {
    Sentry.startSpan({ name: "work", op: "test.work" }, () => {
      setSpanStatus("error");
    });

    expect(endedSpan("test.work")?.status).toBe("error");
  });

  it("extracts Sentry trace propagation headers", () => {
    const { headers, span } = Sentry.startSpan(
      { name: "work", op: "test.work" },
      (active) => ({
        headers: getTracePropagationHeaders(),
        span: Sentry.spanToJSON(active),
      }),
    );

    expect(headers).toEqual({
      "sentry-trace": `${span.trace_id}-${span.span_id}-1`,
      baggage: expect.stringContaining(`sentry-trace_id=${span.trace_id}`),
      traceparent: `00-${span.trace_id}-${span.span_id}-01`,
    });
  });
});
