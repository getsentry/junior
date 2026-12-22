import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai/compat";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import { createToolWaitWarmer } from "@/chat/cache-warming/tool-wait";
import { useAppContext } from "../../fixtures/app-context";
import { type QueuedApp } from "../../fixtures/cache-warming-idle";
import { useInProcessQueue } from "../../fixtures/in-process-queue";
import { useSentryCapture } from "../../fixtures/sentry";
import { useDatabase } from "../../fixtures/sql";
import { withQueue } from "../../fixtures/config";

useDatabase();

const baseApp = useAppContext();
const queue = useInProcessQueue();
const testApp = (): QueuedApp => withQueue(baseApp(), queue());
const sentry = useSentryCapture();

const model = resolveGatewayModel("anthropic/claude-opus-5.5");

describe("cache warming telemetry", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("records a skipped warmup and its reason on the warmup span", async () => {
    vi.useFakeTimers();
    const warmer = createToolWaitWarmer(
      testApp(),
      "local:test:cache-warming-telemetry",
    );
    const message: AssistantMessage = {
      role: "assistant",
      content: [
        { type: "toolCall", id: "call-1", name: "lookup", arguments: {} },
      ],
      api: "anthropic-messages",
      provider: "vercel-ai-gateway",
      model: model.id,
      usage: {
        input: 10,
        output: 10,
        cacheRead: 60_000,
        cacheWrite: 0,
        totalTokens: 60_020,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "toolUse",
      timestamp: 1,
    };
    await warmer.record(
      {
        model,
        context: { systemPrompt: "Look it up.", messages: [] },
        cacheRetention: "short",
        startedAtMs: Date.now(),
      },
      message,
    );

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    warmer.stop();

    expect(
      sentry.spans.filter((span) => span.name === "cache_warming.warmup"),
    ).toEqual([
      expect.objectContaining({
        attributes: expect.objectContaining({
          "app.cache_warming.cycle": 1,
          "app.cache_warming.outcome": "skipped",
          "app.cache_warming.prefix_tokens": 60_000,
          "app.cache_warming.skip_reason": "few_gaps",
          "app.cache_warming.trigger": "tool_wait",
        }),
      }),
    ]);
  });
});
