import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Model,
} from "@earendil-works/pi-ai";
import { COMPACTION_SUMMARY_PREFIX } from "@/chat/services/context-compaction-marker";
import type { AgentRequestStreamFn } from "@/chat/pi/agent-history";
import { withLogContext } from "@/chat/logging";
import { createTracedStreamFn } from "@/chat/pi/traced-stream";
import * as Sentry from "@/chat/sentry";
import { type SentryCapture, useSentryCapture } from "../../../fixtures/sentry";

const sentry = useSentryCapture();

function fakeModel(id: string): Model<"anthropic-messages"> {
  return { id } as Model<"anthropic-messages">;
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

// Lets the span's result callback run before the test continues.
function flushEvents(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}

type Span = SentryCapture["startedSpans"][number];

function getSpan(index = 0): Span {
  const span = sentry.startedSpans.at(index);
  if (!span) throw new Error("No span started");
  return span;
}

function spanJson(span: Span = getSpan()) {
  return Sentry.spanToJSON(span);
}

function attributesOf(span: Span = getSpan()): Record<string, unknown> {
  return spanJson(span).attributes ?? {};
}

function endCount(span: Span): number {
  return sentry.endedSpans.filter((ended) => ended === span).length;
}

describe("createTracedStreamFn", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("opens a gen_ai.chat span when invoked", async () => {
    const stream = createAssistantMessageEventStream();
    const base = vi.fn(() => stream);

    const traced = createTracedStreamFn({ base: base as AgentRequestStreamFn });
    const returned = await traced(
      fakeModel("openai/gpt-5.4"),
      { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
      undefined,
    );

    expect(returned).toBe(stream);
    expect(sentry.startedSpans).toHaveLength(1);
    expect(attributesOf()["sentry.op"]).toBe("gen_ai.chat");
    expect(spanJson().name).toBe("chat openai/gpt-5.4");
  });

  it("names the agent that makes the request", async () => {
    const base = vi.fn(() => createAssistantMessageEventStream());

    await createTracedStreamFn({
      agentName: "Junior",
      base: base as AgentRequestStreamFn,
    })(
      fakeModel("anthropic/claude-opus-5.5"),
      { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
      undefined,
    );

    expect(attributesOf()["gen_ai.agent.name"]).toBe("Junior");
  });

  it("omits opt-in semantic content when privacy is unknown", async () => {
    const stream = createAssistantMessageEventStream();
    const base = vi.fn(() => stream);

    const traced = createTracedStreamFn({ base: base as AgentRequestStreamFn });
    await traced(
      fakeModel("openai/gpt-5.4"),
      {
        systemPrompt: "you are junior",
        messages: [{ role: "user", content: "hello", timestamp: 0 }],
      },
      undefined,
    );

    const opts = { attributes: attributesOf() };
    expect(opts.attributes["gen_ai.provider.name"]).toBe("vercel-ai-gateway");
    expect(opts.attributes["server.address"]).toBe("ai-gateway.vercel.sh");
    expect(opts.attributes["gen_ai.input.message_count"]).toBe(1);
    expect(opts.attributes["gen_ai.input.content_chars"]).toBe(5);
    expect(opts.attributes["gen_ai.input.messages.size"]).toBe(5);
    expect(opts.attributes["gen_ai.input.roles"]).toEqual(["user"]);
    expect(opts.attributes["gen_ai.system_instructions.content_chars"]).toBe(
      14,
    );
    expect(opts.attributes["app.conversation.privacy"]).toBe("private");
    expect(opts.attributes["gen_ai.input.messages"]).toBeUndefined();
    expect(opts.attributes["gen_ai.system_instructions"]).toBeUndefined();
    expect(opts.attributes["gen_ai.operation.name"]).toBe("chat");
    expect(opts.attributes["gen_ai.request.model"]).toBe("openai/gpt-5.4");
  });

  it("hashes the provider request body and leaves it unchanged", async () => {
    // Runs one call whose provider builds `payload`, and returns the
    // `app.ai.request.*` attributes that the span got.
    const hashesFor = async (payload: Record<string, unknown>) => {
      let hookResult: unknown = "not called";
      const base: AgentRequestStreamFn = async (model, _context, options) => {
        hookResult = await options?.onPayload?.(payload, model);
        return createAssistantMessageEventStream();
      };
      await createTracedStreamFn({ base })(
        fakeModel("anthropic/claude-opus-5.5"),
        { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
        undefined,
      );
      expect(hookResult).toBeUndefined();
      return Object.fromEntries(
        Object.entries(attributesOf(getSpan(-1))).filter(([key]) =>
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

  it("records AI Gateway routing from the provider stream", async () => {
    const onProviderStreamEvent = vi.fn();
    const event = {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      provider_metadata: {
        gateway: { routing: { finalProvider: "bedrock" } },
      },
    };
    const base: AgentRequestStreamFn = async (model, _context, options) => {
      await options?.onProviderStreamEvent?.(event, model);
      return createAssistantMessageEventStream();
    };
    await createTracedStreamFn({ base })(
      fakeModel("anthropic/claude-opus-5.5"),
      { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
      { onProviderStreamEvent },
    );

    expect(attributesOf()["app.ai.gateway.provider"]).toBe("bedrock");
    // The caller's hook still sees the event.
    expect(onProviderStreamEvent).toHaveBeenCalledWith(
      event,
      expect.objectContaining({ id: "anthropic/claude-opus-5.5" }),
    );
  });

  it("keeps private conversation content out of semantic attributes", async () => {
    const stream = createAssistantMessageEventStream();
    const base = vi.fn(() => stream);
    const privatePrompt =
      "private prompt\nslack.conversation.type: private_channel\nslack.conversation.name: #private-roadmap";

    const traced = createTracedStreamFn({
      base: base as AgentRequestStreamFn,
      conversationPrivacy: "private",
    });
    await traced(
      fakeModel("openai/gpt-5.4"),
      {
        systemPrompt: "private system",
        messages: [{ role: "user", content: privatePrompt, timestamp: 0 }],
      },
      undefined,
    );

    const opts = { attributes: attributesOf() };
    expect(opts.attributes["app.conversation.privacy"]).toBe("private");
    expect(opts.attributes["gen_ai.input.message_count"]).toBe(1);
    expect(opts.attributes["gen_ai.input.content_chars"]).toBe(
      privatePrompt.length,
    );
    expect(opts.attributes["gen_ai.input.messages"]).toBeUndefined();
    expect(opts.attributes["gen_ai.system_instructions"]).toBeUndefined();

    stream.end({
      ...fakeMessage(),
      content: [{ type: "text", text: "secret" }],
    });
    await stream.result();
    await new Promise((r) => setImmediate(r));

    const span = getSpan();
    const endAttributes = attributesOf(span);
    expect(endAttributes["gen_ai.output.message_count"]).toBe(1);
    expect(endAttributes["gen_ai.output.content_chars"]).toBe(6);
    expect(endAttributes["gen_ai.output.messages.size"]).toBe(6);
    expect(endAttributes["gen_ai.output.messages"]).toBeUndefined();
  });

  it("sets output.messages, usage tokens, finish_reasons, response.model after stream completion", async () => {
    const stream = createAssistantMessageEventStream();
    const base = vi.fn(() => stream);

    const callerAttributes = vi.fn((message: AssistantMessage) => ({
      "app.caller.input": message.usage.input,
    }));
    const traced = createTracedStreamFn({
      base: base as AgentRequestStreamFn,
      conversationPrivacy: "public",
      endAttributes: callerAttributes,
    });
    const returned = await traced(
      fakeModel("openai/gpt-5.4"),
      { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
      undefined,
    );

    // Resolve the stream's terminal Promise to trigger end-attribute population.
    const finalMessage = fakeMessage();
    finalMessage.usage = {
      ...finalMessage.usage,
      input: 97,
      cacheWrite: 3,
      cacheWrite1h: 2,
    };
    stream.end(finalMessage);
    for await (const _event of returned) {
      // Read the stream like the agent loop does.
    }
    await expect(returned.result()).resolves.toBe(finalMessage);
    // Allow the .then callback to flush.
    await flushEvents();

    const span = getSpan();
    const endAttributes = attributesOf(span);
    expect(typeof endAttributes["gen_ai.output.messages"]).toBe("string");
    expect(endAttributes["gen_ai.usage.input_tokens"]).toBe(100);
    expect(endAttributes["gen_ai.usage.output_tokens"]).toBe(5);
    expect(endAttributes["gen_ai.usage.cache_creation.input_tokens"]).toBe(3);
    expect(endAttributes["app.ai.usage.cache_write_1h"]).toBe(2);
    expect(endAttributes["app.caller.input"]).toBe(97);
    expect(endAttributes["gen_ai.response.finish_reasons"]).toEqual(["stop"]);
    expect(endAttributes["gen_ai.response.model"]).toBe("openai/gpt-5.4");
    expect(endCount(span)).toBe(1);
  });

  it("serializes gen_ai.output.messages in canonical format for public conversations", async () => {
    const stream = createAssistantMessageEventStream();
    const base = vi.fn(() => stream);

    const traced = createTracedStreamFn({
      base: base as AgentRequestStreamFn,
      conversationPrivacy: "public",
    });
    await traced(
      fakeModel("openai/gpt-5.4"),
      { messages: [{ role: "user", content: "hello", timestamp: 0 }] },
      undefined,
    );

    stream.end({
      ...fakeMessage(),
      content: [
        { type: "thinking", thinking: "I should use the search tool." },
        { type: "thinking", thinking: "", redacted: true },
        { type: "text", text: "The answer is 42." },
        {
          type: "toolCall",
          id: "call_1",
          name: "search",
          arguments: { q: "foo" },
        },
      ],
      stopReason: "toolUse",
    });
    await stream.result();
    await new Promise((r) => setImmediate(r));

    const span = getSpan();
    const endAttributes = attributesOf(span);

    const outputMessages = JSON.parse(
      endAttributes["gen_ai.output.messages"] as string,
    );
    expect(outputMessages).toHaveLength(1);
    const msg = outputMessages[0];
    expect(msg.role).toBe("assistant");
    expect(msg.finish_reason).toBe("tool_call");
    expect(msg.parts).toEqual([
      { type: "reasoning", content: "I should use the search tool." },
      { type: "text", content: "The answer is 42." },
      {
        type: "tool_call",
        id: "call_1",
        name: "search",
        arguments: { q: "foo" },
      },
    ]);
    // must NOT contain raw pi-ai fields
    expect(msg).not.toHaveProperty("content");
    expect(msg).not.toHaveProperty("stopReason");
    expect(msg).not.toHaveProperty("api");
    expect(msg).not.toHaveProperty("usage");

    // input messages should also be in canonical format
    const inputMessages = JSON.parse(
      endAttributes["gen_ai.input.messages"] as string,
    );
    expect(inputMessages[0]).toEqual({
      role: "user",
      parts: [{ type: "text", content: "hello" }],
    });
  });

  it("normalizes Pi toolUse finish reasons for telemetry", async () => {
    const stream = createAssistantMessageEventStream();
    const base = vi.fn(() => stream);

    const traced = createTracedStreamFn({ base: base as AgentRequestStreamFn });
    await traced(
      fakeModel("openai/gpt-5.4"),
      { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
      undefined,
    );

    stream.end({ ...fakeMessage(), stopReason: "toolUse" });
    await stream.result();
    await new Promise((r) => setImmediate(r));

    const span = getSpan();
    const endAttributes = attributesOf(span);
    expect(endAttributes["gen_ai.response.finish_reasons"]).toEqual([
      "tool_call",
    ]);
  });

  it("inherits LogContext attributes (e.g. gen_ai.conversation.id) onto the chat span", async () => {
    const stream = createAssistantMessageEventStream();
    const base = vi.fn(() => stream);
    const traced = createTracedStreamFn({ base: base as AgentRequestStreamFn });

    await withLogContext(
      { conversationId: "conv_123", runId: "run_456" },
      async () => {
        await traced(
          fakeModel("openai/gpt-5.4"),
          { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
          undefined,
        );
      },
    );

    const opts = { attributes: attributesOf() };
    expect(opts.attributes["gen_ai.conversation.id"]).toBe("conv_123");
    expect(opts.attributes["app.run.id"]).toBe("run_456");
    // wrapper-supplied attributes still present
    expect(opts.attributes["gen_ai.operation.name"]).toBe("chat");
    expect(opts.attributes["gen_ai.request.model"]).toBe("openai/gpt-5.4");
  });

  it("marks inference spans that use compacted conversation context", async () => {
    const stream = createAssistantMessageEventStream();
    const base = vi.fn(() => stream);
    const traced = createTracedStreamFn({ base: base as AgentRequestStreamFn });

    await traced(
      fakeModel("openai/gpt-5.4"),
      {
        messages: [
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
        ],
      },
      undefined,
    );

    const opts = { attributes: attributesOf() };
    expect(opts.attributes["gen_ai.conversation.compacted"]).toBe(true);
  });

  it("ends the span when the stream errors", async () => {
    const stream = createAssistantMessageEventStream();
    const base = vi.fn(() => stream);

    const traced = createTracedStreamFn({ base: base as AgentRequestStreamFn });
    await traced(
      fakeModel("openai/gpt-5.4"),
      { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
      undefined,
    );

    // pi-ai's AssistantMessageEventStream resolves `result()` with the carrier
    // AssistantMessage on `error` events instead of rejecting, so the wrapper's
    // `.then` success arm runs on the error path. The load-bearing invariant
    // is that the span ends exactly once.
    const errorMessage = { ...fakeMessage(), stopReason: "error" as const };
    stream.push({ type: "error", reason: "error", error: errorMessage });
    await stream.result();
    await new Promise((r) => setImmediate(r));

    const span = getSpan();
    expect(endCount(span)).toBe(1);
    expect(spanJson(span).status).toBe("error");
    const endAttributes = attributesOf(span);
    expect(endAttributes["error.type"]).toBeDefined();
  });

  it("sets error status and ends the span when base() throws", async () => {
    const base = vi.fn(() => {
      throw new Error("gateway down");
    });

    const traced = createTracedStreamFn({ base: base as AgentRequestStreamFn });
    await expect(
      traced(
        fakeModel("openai/gpt-5.4"),
        { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
        undefined,
      ),
    ).rejects.toThrow("gateway down");

    const span = getSpan();
    expect(spanJson(span).status).toBe("error");
    expect(endCount(span)).toBe(1);
  });

  it("sets error status and ends the span when stream.result() rejects", async () => {
    const stream = createAssistantMessageEventStream();
    stream.result = () => Promise.reject(new Error("stream failure"));
    const base = vi.fn(() => stream);

    const traced = createTracedStreamFn({ base: base as AgentRequestStreamFn });
    await traced(
      fakeModel("openai/gpt-5.4"),
      { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
      undefined,
    );

    stream.end();
    await flushEvents();

    const span = getSpan();
    expect(spanJson(span).status).toBe("error");
    expect(endCount(span)).toBe(1);
  });

  it("ends the span even when setAttributes throws in the success callback", async () => {
    const stream = createAssistantMessageEventStream();
    const base = vi.fn(() => stream);

    const traced = createTracedStreamFn({ base: base as AgentRequestStreamFn });
    await traced(
      fakeModel("openai/gpt-5.4"),
      { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
      undefined,
    );

    const span = getSpan();
    vi.spyOn(span, "setAttributes").mockImplementation(() => {
      throw new Error("setAttributes exploded");
    });

    stream.end(fakeMessage());
    await stream.result();
    await new Promise((r) => setImmediate(r));

    expect(endCount(span)).toBe(1);
  });
});
