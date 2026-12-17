import { streamSimple } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import { modelClient } from "@/core/model/client";
import { gatewayModelSpans } from "@/turn-steps/model-spans";
import { engineTracer } from "@/turn-steps/tracer";

describe("model client", () => {
  it("returns an aborted reply with no failure instead of throwing when its signal aborts", async () => {
    const client = modelClient({
      apiKey: async () => "test-key",
      resolveModel: resolveGatewayModel,
      spans: gatewayModelSpans("Junior"),
      tracer: engineTracer,
      send: streamSimple,
    });
    const controller = new AbortController();
    controller.abort();

    const { message, failure } = await client.complete(
      {
        model: {
          id: "anthropic/claude-opus-5.5",
          reasoning: "low",
          recordContent: false,
          refusalFallbackId: null,
        },
        session: "conversation-1",
        context: { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
      },
      controller.signal,
    );

    expect(message.stopReason).toBe("aborted");
    expect(failure).toBeUndefined();
  });

  it("caps the reply's output tokens only when the request sets a cap", async () => {
    const caps: Array<number | undefined> = [];
    const client = modelClient({
      apiKey: async () => "test-key",
      resolveModel: resolveGatewayModel,
      spans: gatewayModelSpans("Junior"),
      tracer: engineTracer,
      send: (model, context, options) => {
        caps.push(options?.maxTokens);
        return streamSimple(model, context, options);
      },
    });
    const controller = new AbortController();
    controller.abort();
    const request = {
      model: {
        id: "anthropic/claude-opus-5.5",
        reasoning: "low" as const,
        recordContent: false,
        refusalFallbackId: null,
      },
      session: "conversation-1",
      context: {
        messages: [{ role: "user" as const, content: "hi", timestamp: 0 }],
      },
    };

    await client.complete(request, controller.signal);
    await client.complete(
      { ...request, maxOutputTokens: 8000 },
      controller.signal,
    );

    expect(caps).toEqual([undefined, 8000]);
  });
});
