import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as z from "zod";
import type { ModelStream } from "@/chat/pi/model-streams";
import { useLogRecords } from "../../fixtures/logging";
import { useSentryCapture } from "../../fixtures/sentry";
import { VERCEL_DEPLOYMENT_OIDC_TOKEN } from "../../msw/handlers/workload-identity";

const mocks = vi.hoisted(() => ({
  completeSimple: vi.fn(),
  createGatewayProvider: vi.fn(() => ({
    chat: vi.fn((modelId: string) => ({ modelId })),
    decisionModel: vi.fn((modelId: string) => ({ modelId })),
    embeddingModel: vi.fn((modelId: string) => ({ modelId })),
    rerankingModel: vi.fn((modelId: string) => ({ modelId })),
    transcriptionModel: vi.fn((modelId: string) => ({ modelId })),
  })),
  decide: vi.fn(),
  embedMany: vi.fn(),
  generateObject: vi.fn(),
  noObjectGeneratedErrorIsInstance: vi.fn(),
  rerank: vi.fn(),
  transcribe: vi.fn(),
}));

// The app's model stream; `completeSimple` stands in for its result.
const stream = (...args: Parameters<ModelStream>) => ({
  result: () => mocks.completeSimple(...args),
});

vi.mock("@ai-sdk/gateway", () => ({
  createGatewayProvider: mocks.createGatewayProvider,
}));

vi.mock("ai", () => ({
  embedMany: mocks.embedMany,
  experimental_decide: mocks.decide,
  generateObject: mocks.generateObject,
  NoObjectGeneratedError: {
    isInstance: mocks.noObjectGeneratedErrorIsInstance,
  },
  rerank: mocks.rerank,
  transcribe: mocks.transcribe,
}));

const records = useLogRecords();
const sentry = useSentryCapture();

/** Attributes of the spans that the call ended, oldest first. */
function spanAttributes(index = 0): Record<string, unknown> {
  return sentry.spans[index]?.attributes ?? {};
}

/** Warnings, errors, and captures that the call reported. */
function reportedFailures(): unknown[] {
  return [
    ...records.filter((record) => record.level !== "info"),
    ...sentry.events,
  ];
}

describe("resolveGatewayModel", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["openai/gpt-6-astra", 1_050_000],
    ["openai/gpt-6-luna", 1_050_000],
    ["anthropic/claude-opus-5.5", 1_000_000],
  ] as const)(
    "loads %s before pi-ai publishes it",
    async (modelId, contextWindow) => {
      const { resolveGatewayModel } = await import("@/chat/pi/gateway-models");

      expect(resolveGatewayModel(modelId)).toEqual(
        expect.objectContaining({
          id: modelId,
          provider: "vercel-ai-gateway",
          contextWindow,
          maxTokens: 128_000,
        }),
      );
    },
  );
});

describe("completeText", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("creates a gen_ai.chat span for provider completions", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", VERCEL_DEPLOYMENT_OIDC_TOKEN);
    mocks.completeSimple.mockImplementation(
      async (_model, _context, options) => {
        await options.onResponse?.({
          status: 200,
          headers: { "x-vercel-id": "iad1::iad1::abc-123" },
        });
        return {
          content: [{ type: "text", text: "hello world" }],
          stopReason: "stop",
          responseId: "gen_123",
          usage: {
            input: 12,
            output: 4,
            totalTokens: 16,
          },
        };
      },
    );

    const { completeText, GEN_AI_PROVIDER_NAME } =
      await import("@/chat/pi/client");
    const { runWithConversationPrivacy } =
      await import("@/chat/conversation-privacy");

    const result = await runWithConversationPrivacy("public", () =>
      completeText({
        stream,
        modelId: "openai/gpt-4o-mini",
        system: "Be concise.",
        messages: [{ role: "user", content: "hi", timestamp: 1 }] as any,
        thinkingLevel: "low",
        cacheRetention: "none",
        sessionId: "slack:C123:1700000000.000",
      }),
    );

    expect(result.text).toBe("hello world");
    expect(sentry.spans).toHaveLength(1);
    expect(mocks.completeSimple).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        apiKey: VERCEL_DEPLOYMENT_OIDC_TOKEN,
        cacheRetention: "none",
        sessionId: "slack:C123:1700000000.000",
      }),
    );

    const attributes = spanAttributes();
    expect(sentry.spans[0]?.name).toBe("chat openai/gpt-4o-mini");
    expect(attributes["sentry.op"]).toBe("gen_ai.chat");
    expect(attributes).toEqual(
      expect.objectContaining({
        "gen_ai.provider.name": GEN_AI_PROVIDER_NAME,
        "gen_ai.operation.name": "chat",
        "gen_ai.request.model": "openai/gpt-4o-mini",
        "server.address": "ai-gateway.vercel.sh",
        "gen_ai.request.reasoning.level": "low",
        "gen_ai.provider.auth_mode": "oidc",
      }),
    );
    expect(attributes["gen_ai.system_instructions"]).toBeDefined();
    expect(attributes["gen_ai.input.messages"]).toBeDefined();

    expect(attributes).toEqual(
      expect.objectContaining({
        "gen_ai.output.messages": expect.any(String),
        "gen_ai.response.finish_reasons": ["stop"],
        "gen_ai.response.id": "gen_123",
        "app.ai.gateway.vercel_id": "iad1::iad1::abc-123",
      }),
    );
  });

  it("omits opt-in semantic content for non-public conversation traces", async () => {
    mocks.completeSimple.mockResolvedValue({
      content: [{ type: "text", text: "private answer" }],
      stopReason: "stop",
      usage: { input: 12, output: 4, totalTokens: 16 },
    });

    const { completeText } = await import("@/chat/pi/client");

    await completeText({
      stream,
      modelId: "openai/gpt-4o-mini",
      system: "private system",
      messages: [
        { role: "user", content: "private question", timestamp: 1 },
      ] as any,
      metadata: {
        conversationId: "slack:D1:123",
        channelId: "D1",
      },
    });

    const attributes = spanAttributes();
    expect(attributes).toMatchObject({
      "gen_ai.conversation.id": "slack:D1:123",
      "messaging.destination.name": "D1",
    });
    expect(attributes["app.conversation.privacy"]).toBe("private");
    expect(attributes["server.address"]).toBe("ai-gateway.vercel.sh");
    expect(attributes["gen_ai.input.message_count"]).toBe(1);
    expect(attributes["gen_ai.input.content_chars"]).toBe(16);
    expect(attributes["gen_ai.system_instructions"]).toBeUndefined();
    expect(attributes["gen_ai.input.messages"]).toBeUndefined();

    expect(attributes["gen_ai.output.message_count"]).toBe(1);
    expect(attributes["gen_ai.output.content_chars"]).toBe(14);
    expect(attributes["gen_ai.output.messages"]).toBeUndefined();
  });

  it("scrubs C-prefixed channel traces unless the turn confirmed the channel public", async () => {
    mocks.completeSimple.mockResolvedValue({
      content: [{ type: "text", text: "maybe private answer" }],
      stopReason: "stop",
      usage: { input: 12, output: 4, totalTokens: 16 },
    });

    const { completeText } = await import("@/chat/pi/client");
    const { runWithConversationPrivacy } =
      await import("@/chat/conversation-privacy");

    // Modern Slack private channels also use C ids: without a confirmed
    // signal the capture stays metadata-only.
    await completeText({
      stream,
      modelId: "openai/gpt-4o-mini",
      messages: [
        { role: "user", content: "possibly private question", timestamp: 1 },
      ] as any,
      metadata: { conversationId: "slack:C1:123", channelId: "C1" },
    });
    const noSignal = spanAttributes(0);
    expect(noSignal["app.conversation.privacy"]).toBe("private");
    expect(noSignal["gen_ai.input.messages"]).toBeUndefined();

    // The turn-scoped privacy context carries the source-confirmed signal.
    await runWithConversationPrivacy("public", () =>
      completeText({
        stream,
        modelId: "openai/gpt-4o-mini",
        messages: [
          { role: "user", content: "public question", timestamp: 1 },
        ] as any,
        metadata: { conversationId: "slack:C1:123", channelId: "C1" },
      }),
    );
    const publicSignal = spanAttributes(1);
    expect(publicSignal["app.conversation.privacy"]).toBe("public");
    expect(publicSignal["gen_ai.input.messages"]).toContain("public question");
  });

  it("uses AI SDK structured output for object completions", async () => {
    mocks.generateObject.mockResolvedValue({
      object: { ok: true },
      finishReason: "stop",
      usage: {
        inputTokens: 10,
        inputTokenDetails: {
          noCacheTokens: 8,
          cacheReadTokens: 2,
          cacheWriteTokens: 0,
        },
        outputTokens: 3,
        outputTokenDetails: { textTokens: 3, reasoningTokens: 1 },
        totalTokens: 13,
      },
    });

    const { completeObject } = await import("@/chat/pi/client");
    const schema = z.object({ ok: z.boolean() });

    const result = await completeObject({
      modelId: "openai/gpt-4o-mini",
      schema,
      prompt: "return json",
      system: "structured only",
    });

    expect(result).toEqual({
      costUsd: 0.00000315,
      object: { ok: true },
    });
    expect(mocks.generateObject).toHaveBeenCalledWith(
      expect.objectContaining({
        model: { modelId: "openai/gpt-4o-mini" },
        schema,
        prompt: "return json",
        system: "structured only",
      }),
    );
    expect(spanAttributes()["gen_ai.response.finish_reasons"]).toEqual([
      "stop",
    ]);
  });

  it("keeps a successful object when cost estimation fails", async () => {
    mocks.generateObject.mockResolvedValue({
      object: { ok: true },
      finishReason: "stop",
      usage: {
        inputTokens: 10,
        inputTokenDetails: {
          noCacheTokens: 10,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        outputTokens: 3,
        outputTokenDetails: { textTokens: 3, reasoningTokens: 0 },
        totalTokens: 13,
      },
    });
    const { completeObject } = await import("@/chat/pi/client");
    // A model outside the catalog has no pricing.
    const result = await completeObject({
      modelId: "plugin/custom",
      schema: z.object({ ok: z.boolean() }),
      prompt: "return json",
    });

    expect(result).toEqual({ object: { ok: true } });
  });

  it("rethrows retryable object provider failures without capturing", async () => {
    mocks.generateObject.mockRejectedValue(
      new Error("Anthropic stream ended before message_stop"),
    );

    const { completeObject } = await import("@/chat/pi/client");

    await expect(
      completeObject({
        modelId: "openai/gpt-4o-mini",
        schema: z.object({ ok: z.boolean() }),
        prompt: "return json",
      }),
    ).rejects.toThrow("AI provider error: network");
    expect(reportedFailures()).toEqual([]);
  });

  it("classifies invalid structured output without capturing it or its text", async () => {
    const sdkError = Object.assign(
      new Error("No object generated: could not parse the response.", {
        cause: new Error("JSON parsing failed: Text: model output"),
      }),
      { name: "AI_NoObjectGeneratedError", text: "model output" },
    );
    mocks.generateObject.mockRejectedValue(sdkError);
    // The span records usage first, then the error is classified.
    mocks.noObjectGeneratedErrorIsInstance
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true);

    const { completeObject } = await import("@/chat/pi/client");

    await expect(
      completeObject({
        modelId: "anthropic/claude-haiku-4.5",
        schema: z.object({ ok: z.boolean() }),
        prompt: "return json",
      }),
    ).rejects.toSatisfy((error: Error) => {
      expect(error).toMatchObject({
        kind: "invalid_response",
        message: "AI provider error: invalid_response",
        retryable: false,
      });
      expect(error.cause).toMatchObject({
        name: "AI_NoObjectGeneratedError",
        message: "No object generated: could not parse the response.",
      });
      expect(
        JSON.stringify(error.cause, Object.getOwnPropertyNames(error.cause)),
      ).not.toContain("model output");
      return true;
    });
    expect(reportedFailures()).toEqual([]);
  });

  it("adds reasoning room to the object budget and reports a spent budget", async () => {
    const ai = await vi.importActual<typeof import("ai")>("ai");
    const { MockLanguageModelV4 } = await import("ai/test");
    // Reasoning used most of the budget, so the JSON stops partway through.
    const model = new MockLanguageModelV4({
      modelId: "openai/gpt-6-luna",
      doGenerate: {
        content: [{ type: "text", text: '{"ok": tr' }],
        finishReason: { unified: "length", raw: "max_output_tokens" },
        usage: {
          inputTokens: {
            total: 100,
            noCache: 100,
            cacheRead: 0,
            cacheWrite: 0,
          },
          outputTokens: { total: 8_500, text: 5, reasoning: 8_495 },
        },
        warnings: [],
      },
    });
    mocks.createGatewayProvider.mockReturnValueOnce({
      chat: vi.fn(() => model),
      decisionModel: vi.fn((modelId: string) => ({ modelId })),
      embeddingModel: vi.fn((modelId: string) => ({ modelId })),
      rerankingModel: vi.fn((modelId: string) => ({ modelId })),
      transcriptionModel: vi.fn((modelId: string) => ({ modelId })),
    });
    mocks.generateObject.mockImplementationOnce(ai.generateObject);
    mocks.noObjectGeneratedErrorIsInstance.mockImplementation(
      ai.NoObjectGeneratedError.isInstance,
    );
    onTestFinished(() => {
      mocks.noObjectGeneratedErrorIsInstance.mockReset();
    });

    const { completeObject } = await import("@/chat/pi/client");

    await expect(
      completeObject({
        modelId: "openai/gpt-6-luna",
        schema: z.object({ ok: z.boolean() }),
        prompt: "return json",
        maxTokens: 2_500,
      }),
    ).rejects.toSatisfy((error: Error) => {
      expect(error).toMatchObject({ kind: "invalid_response" });
      expect(error.cause).toMatchObject({
        name: "StructuredOutputLengthError",
        message: "Structured output hit the output token limit",
      });
      expect(
        JSON.stringify(error.cause, Object.getOwnPropertyNames(error.cause)),
      ).not.toContain('{"ok": tr');
      return true;
    });
    expect(model.doGenerateCalls[0]?.maxOutputTokens).toBe(8_500);
    expect(spanAttributes()).toEqual(
      expect.objectContaining({
        "gen_ai.response.finish_reasons": ["length"],
        "gen_ai.usage.output_tokens": 8_500,
        "gen_ai.usage.reasoning.output_tokens": 8_495,
      }),
    );
  });

  it.each([
    [
      "clamps to the output limit of a catalog model",
      "mistral/mistral-small",
      4_000,
    ],
    [
      "keeps the full limit for a model outside the catalog",
      "plugin/custom",
      8_500,
    ],
  ] as const)("%s", async (_name, modelId, maxOutputTokens) => {
    mocks.generateObject.mockResolvedValue({
      object: { ok: true },
      finishReason: "stop",
      usage: {
        inputTokens: 10,
        inputTokenDetails: {
          noCacheTokens: 10,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        outputTokens: 3,
        outputTokenDetails: { textTokens: 3, reasoningTokens: 0 },
        totalTokens: 13,
      },
    });

    const { completeObject } = await import("@/chat/pi/client");
    await completeObject({
      modelId,
      schema: z.object({ ok: z.boolean() }),
      prompt: "return json",
      maxTokens: 2_500,
    });

    expect(mocks.generateObject).toHaveBeenCalledWith(
      expect.objectContaining({ maxOutputTokens }),
    );
  });

  it("records embedding usage and dimensions on the embedding span", async () => {
    mocks.embedMany.mockResolvedValue({
      embeddings: [
        [0.1, 0.2, 0.3],
        [0.4, 0.5, 0.6],
      ],
      usage: { tokens: 8 },
    });

    const { embedTexts } = await import("@/chat/pi/client");
    const result = await embedTexts({
      modelId: "openai/text-embedding-3-small",
      texts: ["one", "two"],
    });

    expect(result.dimensions).toBe(3);
    expect(result.costUsd).toBe(0.00000016);
    const attributes = spanAttributes();
    expect(attributes["gen_ai.operation.name"]).toBe("embeddings");
    expect(attributes["gen_ai.output.type"]).toBeUndefined();
    expect(attributes).toEqual(
      expect.objectContaining({
        "app.cost.input_usd": 0.00000016,
        "app.cost.total_usd": 0.00000016,
        "gen_ai.embeddings.dimension.count": 3,
        "gen_ai.usage.input_tokens": 8,
      }),
    );
  });

  it("sends the input type only to models that embed queries differently", async () => {
    mocks.embedMany.mockResolvedValue({
      embeddings: [[0.1, 0.2, 0.3]],
      usage: { tokens: 8 },
    });

    const { embedTexts } = await import("@/chat/pi/client");
    await embedTexts({
      inputType: "query",
      modelId: "voyage/voyage-4-lite",
      texts: ["one"],
    });
    await embedTexts({
      inputType: "query",
      modelId: "openai/text-embedding-3-small",
      texts: ["one"],
    });

    expect(mocks.embedMany.mock.calls[0]?.[0]).toMatchObject({
      providerOptions: { voyage: { inputType: "query" } },
    });
    expect(mocks.embedMany.mock.calls[1]?.[0]).not.toHaveProperty(
      "providerOptions",
    );
  });

  it("leaves embedding cost unknown for models without a verified rate", async () => {
    mocks.embedMany.mockResolvedValue({
      embeddings: [[0.1, 0.2, 0.3]],
      usage: { tokens: 8 },
    });

    const { embedTexts } = await import("@/chat/pi/client");
    const result = await embedTexts({
      modelId: "example/unpriced-embedding-model",
      texts: ["one"],
    });

    expect(result).not.toHaveProperty("costUsd");
    expect(spanAttributes()).toEqual(
      expect.objectContaining({
        "gen_ai.embeddings.dimension.count": 3,
        "gen_ai.usage.input_tokens": 8,
      }),
    );
    expect(spanAttributes()).not.toHaveProperty(["app.cost.total_usd"]);
  });

  it("validates embedding output before the embedding span ends", async () => {
    mocks.embedMany.mockResolvedValue({
      embeddings: [[0.1], [0.2, 0.3]],
      usage: { tokens: 8 },
    });

    const { embedTexts } = await import("@/chat/pi/client");

    await expect(
      embedTexts({
        modelId: "openai/text-embedding-3-small",
        texts: ["one", "two"],
      }),
    ).rejects.toThrow("AI provider error: invalid_response");
    expect(sentry.spans).toHaveLength(1);
    expect(spanAttributes()).not.toHaveProperty([
      "gen_ai.embeddings.dimension.count",
    ]);
  });

  it("returns rerank scores in input order with the gateway cost", async () => {
    // The SDK sorts by score and AI Gateway reports cost as a decimal string.
    mocks.rerank.mockResolvedValue({
      providerMetadata: { gateway: { cost: "0.0000074" } },
      ranking: [
        { originalIndex: 1, score: 0.9 },
        { originalIndex: 0, score: 0.2 },
      ],
    });

    const { rerankTexts } = await import("@/chat/pi/client");
    const result = await rerankTexts({
      documents: ["one", "two"],
      modelId: "voyage/rerank-2.5-lite",
      query: "which one",
    });

    expect(result).toEqual({ costUsd: 0.0000074, scores: [0.2, 0.9] });
    expect(spanAttributes()["app.cost.total_usd"]).toBe(0.0000074);
  });

  it("records decision content only in public Conversations", async () => {
    mocks.decide.mockResolvedValue({ answers: {}, usage: {} });
    const { completeDecision } = await import("@/chat/pi/client");
    const { runWithConversationPrivacy } =
      await import("@/chat/conversation-privacy");
    const call = () =>
      completeDecision({
        modelId: "typesafe-ai/jev",
        state: "thread text",
        questions: {},
      });
    await call();
    await runWithConversationPrivacy("public", call);

    expect(spanAttributes(0)["app.conversation.privacy"]).toBe("private");
    expect(JSON.stringify(spanAttributes(0))).not.toContain("thread text");
    expect(spanAttributes(1)["app.conversation.privacy"]).toBe("public");
    expect(spanAttributes(1)["gen_ai.input.messages"]).toContain("thread text");
  });
});

describe("transcribeFromUrl", () => {
  const SIGNED_URL = "https://blob.example.test/a.m4a?signature=secret";

  afterEach(() => {
    vi.clearAllMocks();
  });

  /** Every span attribute and log that the call recorded. */
  function recordedTelemetry(): string {
    return JSON.stringify([sentry.spans, records, sentry.events]);
  }

  it("records model, audio length, cost, and generation id on the span", async () => {
    mocks.transcribe.mockResolvedValue({
      durationInSeconds: 30,
      language: "eng",
      providerMetadata: {
        gateway: { cost: "0.00183336", generationId: "gen_1" },
      },
      segments: [{ endSecond: 0.7, startSecond: 0.1, text: "Hello" }],
      text: "Hello",
    });

    const { transcribeFromUrl } = await import("@/chat/pi/transcription");
    const result = await transcribeFromUrl({
      modelId: "elevenlabs/scribe-v2",
      sourceUrl: SIGNED_URL,
    });

    expect(result).toEqual({
      costUsd: 0.00183336,
      durationSeconds: 30,
      entries: [{ kind: "speech", startSeconds: 0.1, text: "Hello" }],
      language: "eng",
    });
    expect(mocks.transcribe.mock.calls[0]?.[0]).toMatchObject({
      audio: new Uint8Array(),
      providerOptions: { elevenlabs: { diarize: true, sourceUrl: SIGNED_URL } },
    });
    expect(spanAttributes()).toMatchObject({
      "sentry.op": "gen_ai.transcription",
      "gen_ai.operation.name": "transcription",
      "gen_ai.request.model": "elevenlabs/scribe-v2",
      "app.cost.total_usd": 0.00183336,
      "app.transcription.audio_seconds": 30,
      "app.transcription.entry_count": 1,
      "gen_ai.response.id": "gen_1",
    });
    expect(recordedTelemetry()).not.toContain(SIGNED_URL);
    expect(recordedTelemetry()).not.toContain("Hello");
  });

  it("marks a file with no audio on the span without capturing it", async () => {
    mocks.transcribe.mockRejectedValue(
      new Error(
        "File is corrupted. Please ensure it is playable audio. (invalid_audio)",
      ),
    );

    const { NoAudioError, transcribeFromUrl } =
      await import("@/chat/pi/transcription");

    await expect(
      transcribeFromUrl({
        modelId: "elevenlabs/scribe-v2",
        sourceUrl: SIGNED_URL,
      }),
    ).rejects.toBeInstanceOf(NoAudioError);
    expect(spanAttributes()["error.type"]).toBe("invalid_audio");
    expect(sentry.events).toEqual([]);
  });
});
