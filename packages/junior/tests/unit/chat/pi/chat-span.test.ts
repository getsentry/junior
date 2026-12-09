import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Message,
  type Model,
  type SimpleStreamOptions,
  type StreamFunction,
} from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import {
  setChatSpanEndAttributes,
  setChatSpanStartAttributes,
  shouldRecordChatContent,
  withChatRequestTelemetry,
  withChatSpanAttributes,
} from "@/chat/pi/chat-span";
import { runWithConversationPrivacy } from "@/chat/conversation-privacy";
import { COMPACTION_SUMMARY_PREFIX } from "@/chat/services/context-compaction-marker";
import * as Sentry from "@/chat/sentry";
import { useSentryCapture } from "../../../fixtures/sentry";

useSentryCapture();

type Span = ReturnType<typeof Sentry.getActiveSpan> & {};

/**
 * Run `call` inside an active span, like the `gen_ai.chat` span that the
 * SDK's `piAiIntegration` has active while Pi calls the provider.
 */
function inChatSpan(call: () => unknown, origin = "auto.ai.pi_ai"): Span {
  return Sentry.startSpanManual(
    { name: "chat openai/gpt-5.4", attributes: { "sentry.origin": origin } },
    (span) => {
      call();
      return span;
    },
  );
}

function attributesOf(span: Span): Record<string, unknown> {
  return Sentry.spanToJSON(span).attributes ?? {};
}

const model = { id: "openai/gpt-5.4" } as Model<"anthropic-messages">;

function transcript(messages: Message[], systemPrompt?: string) {
  return normalizeContext({ systemPrompt, messages });
}

function fakeMessage(): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: "hi" }],
    api: "anthropic-messages",
    provider: "vercel-ai-gateway",
    model: "openai/gpt-5.4",
    usage: {
      input: 100,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 105,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

type Provider = StreamFunction<"anthropic-messages", SimpleStreamOptions>;

describe("withChatSpanAttributes", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("calls the provider unchanged outside a pi-ai chat span", async () => {
    const stream = createAssistantMessageEventStream();
    const base = vi.fn<Provider>(() => stream);
    const options = { maxTokens: 1 };

    expect(withChatSpanAttributes(base)(model, transcript([]), options)).toBe(
      stream,
    );
    const span = inChatSpan(
      () =>
        expect(
          withChatSpanAttributes(base)(model, transcript([]), options),
        ).toBe(stream),
      "manual",
    );
    expect(base).toHaveBeenCalledWith(model, expect.anything(), options);
    expect(attributesOf(span)).not.toHaveProperty("gen_ai.input.message_count");
  });

  it("describes the conversation messages without the system prompt", async () => {
    const base = vi.fn<Provider>(() => createAssistantMessageEventStream());

    const span = inChatSpan(() =>
      withChatSpanAttributes(base)(
        model,
        transcript(
          [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: `${COMPACTION_SUMMARY_PREFIX}\nsummary`,
                },
              ],
              timestamp: 0,
            },
            { role: "user", content: "hello", timestamp: 0 },
          ],
          "you are junior",
        ),
        undefined,
      ),
    );

    expect(attributesOf(span)).toMatchObject({
      "gen_ai.conversation.compacted": true,
      "gen_ai.input.message_count": 2,
      "gen_ai.input.roles": ["user"],
      "gen_ai.system_instructions.content_chars": 14,
    });
  });

  it("adds the privacy and the attributes of the request when the span starts", () => {
    const span = inChatSpan(() => undefined);
    withChatRequestTelemetry(
      { attributes: { "gen_ai.prompt.name": "context_summary" } },
      () => setChatSpanStartAttributes(span),
    );

    expect(attributesOf(span)).toMatchObject({
      "app.conversation.privacy": "private",
      "gen_ai.prompt.name": "context_summary",
    });
  });

  it("adds the end attributes of the request when the span ends", async () => {
    const stream = createAssistantMessageEventStream();
    const span = inChatSpan(() =>
      withChatRequestTelemetry(
        { endAttributes: () => ({ "app.compaction.next_input.size": 7 }) },
        () =>
          withChatSpanAttributes(() => stream)(
            model,
            transcript([{ role: "user", content: "hi", timestamp: 0 }]),
            undefined,
          ),
      ),
    );

    const message = fakeMessage();
    message.usage = {
      ...message.usage,
      cacheRead: 300,
      cacheWrite1h: 3,
      cost: { ...message.usage.cost, total: 0.25 },
    };
    stream.end(message);
    await stream.result();
    setChatSpanEndAttributes(span, undefined, { response: message });

    expect(attributesOf(span)).toMatchObject({
      "app.ai.usage.cache_write_1h": 3,
      "app.cost.total_usd": 0.25,
      "gen_ai.usage.cache_hit_ratio": 0.75,
      "app.compaction.next_input.size": 7,
      "gen_ai.output.message_count": 1,
    });
  });

  it("records the provider error", () => {
    const span = inChatSpan(() => undefined);
    setChatSpanEndAttributes(span, undefined, {
      response: {
        ...fakeMessage(),
        stopReason: "error",
        errorMessage: "upstream exploded",
      },
    });

    expect(attributesOf(span)["error.type"]).toBeDefined();
  });

  it("ignores spans that ended without a message", () => {
    const span = inChatSpan(() => undefined);
    const before = attributesOf(span);
    setChatSpanEndAttributes(span, undefined, {
      error: new Error("aborted"),
    });

    expect(attributesOf(span)).toEqual(before);
  });

  it("records AI Gateway routing from the provider stream", async () => {
    const onProviderStreamEvent = vi.fn();
    const event = {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      provider_metadata: {
        gateway: { routing: { finalProvider: "bedrock" } },
      },
    };
    let sent: Promise<void> = Promise.resolve();
    const base: Provider = (requestModel, _context, options) => {
      sent = (async () => {
        await options?.onProviderStreamEvent?.(event, requestModel);
      })();
      return createAssistantMessageEventStream();
    };
    const span = inChatSpan(() =>
      withChatSpanAttributes(base)(model, transcript([]), {
        onProviderStreamEvent,
      }),
    );
    await sent;

    expect(attributesOf(span)["app.ai.gateway.provider"]).toBe("bedrock");
    // The caller's hook still sees the event.
    expect(onProviderStreamEvent).toHaveBeenCalledWith(event, model);
  });

  it("hashes the provider request body and leaves it unchanged", async () => {
    // Runs one call whose provider builds `payload`, and returns the
    // `app.ai.request.*` attributes that the span got.
    const hashesFor = async (payload: Record<string, unknown>) => {
      let hookResult: unknown = "not called";
      let sent: Promise<void> = Promise.resolve();
      const base: Provider = (requestModel, _context, options) => {
        sent = (async () => {
          hookResult = await options?.onPayload?.(payload, requestModel);
        })();
        return createAssistantMessageEventStream();
      };
      const span = inChatSpan(() =>
        withChatSpanAttributes(base)(model, transcript([]), undefined),
      );
      await sent;
      expect(hookResult).toBeUndefined();
      return Object.fromEntries(
        Object.entries(attributesOf(span)).filter(([key]) =>
          key.startsWith("app.ai.request."),
        ),
      );
    };
    const breakpoint = { type: "ephemeral" };
    // Like Pi: the last user message becomes a text block with the
    // breakpoint, and earlier ones keep string content.
    const user = (text: string, cached = false) => ({
      role: "user",
      content: cached
        ? [{ type: "text", text, cache_control: breakpoint }]
        : text,
    });
    const reply = {
      role: "assistant",
      content: [{ type: "text", text: "a1" }],
    };
    const request = (
      messages: unknown[],
      description = "Search the web.",
      cached = true,
      effort = "high",
    ) => ({
      model: "anthropic/claude-opus-5.5",
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort },
      system: [
        {
          type: "text",
          text: "you are junior",
          cache_control: cached ? breakpoint : undefined,
        },
      ],
      tools: [
        {
          name: "search",
          description,
          input_schema: { type: "object", properties: {} },
          cache_control: cached ? breakpoint : undefined,
        },
      ],
      messages,
    });

    const first = await hashesFor(request([user("u1", true)]));
    const appended = await hashesFor(
      request([user("u1"), reply, user("u2", true)]),
    );
    const edited = await hashesFor(
      request([user("u1 edited"), reply, user("u2", true)]),
    );
    const withoutBreakpoints = await hashesFor(
      request([user("u1"), reply, user("u2")], "Search the web.", false),
    );
    const otherTool = await hashesFor(
      request([user("u1", true)], "Search the internet."),
    );
    const otherEffort = await hashesFor(
      request([user("u1", true)], "Search the web.", true, "medium"),
    );

    expect(first["app.ai.request.tools.count"]).toBe(1);
    expect(first["app.ai.request.messages.count"]).toBe(1);
    expect(first["app.ai.request.tools.hash"]).toMatch(/^[0-9a-f]{16}$/);
    expect(first["app.ai.request.system_instructions.hash"]).toMatch(
      /^[0-9a-f]{16}$/,
    );
    expect(first).not.toHaveProperty(
      "app.ai.request.messages.before_last_reply.hash",
    );
    expect(appended["app.ai.request.messages.before_last_reply.hash"]).toBe(
      first["app.ai.request.messages.hash"],
    );
    expect(edited["app.ai.request.messages.before_last_reply.hash"]).not.toBe(
      first["app.ai.request.messages.hash"],
    );
    expect(appended["app.ai.request.prefix.before_last_reply.hash"]).toBe(
      first["app.ai.request.prefix.hash"],
    );
    expect(edited["app.ai.request.prefix.before_last_reply.hash"]).not.toBe(
      first["app.ai.request.prefix.hash"],
    );
    expect(first).not.toHaveProperty(
      "app.ai.request.prefix.before_last_reply.hash",
    );
    expect(first["app.ai.request.thinking.type"]).toBe("adaptive");
    expect(first["app.ai.request.effort"]).toBe("high");
    expect(otherEffort["app.ai.request.effort"]).toBe("medium");
    expect(otherEffort["app.ai.request.prefix.hash"]).not.toBe(
      first["app.ai.request.prefix.hash"],
    );
    for (const key of [
      "app.ai.request.tools.hash",
      "app.ai.request.system_instructions.hash",
      "app.ai.request.messages.hash",
    ]) {
      expect(otherEffort[key]).toBe(first[key]);
    }
    expect(withoutBreakpoints).toEqual(appended);
    expect(otherTool["app.ai.request.tools.hash"]).not.toBe(
      first["app.ai.request.tools.hash"],
    );
    expect(otherTool["app.ai.request.system_instructions.hash"]).toBe(
      first["app.ai.request.system_instructions.hash"],
    );

    // A 1920x1080 PNG header, and an image whose size cannot be read.
    const png = Buffer.alloc(24);
    png.writeUInt32BE(0x89504e47, 0);
    png.write("IHDR", 12, "latin1");
    png.writeUInt32BE(1920, 16);
    png.writeUInt32BE(1080, 20);
    const image = (mediaType: string, data: Buffer) => ({
      type: "image",
      source: {
        type: "base64",
        media_type: mediaType,
        data: data.toString("base64"),
      },
    });
    const withImages = await hashesFor(
      request([
        {
          role: "user",
          content: [image("image/png", png), { type: "text", text: "u1" }],
        },
        reply,
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "call-1",
              content: [image("image/jpeg", Buffer.from("not a jpeg"))],
            },
          ],
        },
      ]),
    );
    expect(withImages).toMatchObject({
      "app.ai.request.images.count": 2,
      // 2,691 for the PNG on the high-resolution tier, plus the flat 1,920.
      "app.ai.request.images.estimate": 4_611,
      "app.ai.request.images.unsized": 1,
    });
    expect(
      Object.keys(first).filter((key) =>
        key.startsWith("app.ai.request.images."),
      ),
    ).toEqual([]);
  });
});

describe("shouldRecordChatContent", () => {
  it("records content only in a public Conversation", () => {
    expect(shouldRecordChatContent()).toBe(false);
    expect(runWithConversationPrivacy("private", shouldRecordChatContent)).toBe(
      false,
    );
    expect(runWithConversationPrivacy("public", shouldRecordChatContent)).toBe(
      true,
    );
  });

  it("records no content for a request that drops it", () => {
    expect(
      runWithConversationPrivacy("public", () =>
        withChatRequestTelemetry(
          { messageAttributeMode: "metadata" },
          shouldRecordChatContent,
        ),
      ),
    ).toBe(false);
  });
});
