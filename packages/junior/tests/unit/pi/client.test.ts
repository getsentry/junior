import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import type { ModelStream } from "@/chat/pi/model-streams";
import { useLogRecords } from "../../fixtures/logging";
import { useSentryCapture } from "../../fixtures/sentry";
import { VERCEL_DEPLOYMENT_OIDC_TOKEN } from "../../msw/handlers/workload-identity";
import { mswServer } from "../../msw/server";

const gatewayApiKey = "test-gateway-key";

const completeSimple = vi.fn();

// The app's model stream; `completeSimple` stands in for its result.
const stream = (...args: Parameters<ModelStream>) => ({
  result: () => completeSimple(...args),
});

const GATEWAY_URL = "https://ai-gateway.vercel.sh/v4/ai";

/** One AI Gateway request: its model header and JSON body. */
interface GatewayRequest {
  modelId: string | null;
  body: Record<string, unknown>;
}

/**
 * Answer every AI Gateway call to `route` with `answer`. Returns the
 * requests that it received.
 */
function answerGateway(
  route: string,
  answer: () => Response,
): GatewayRequest[] {
  const requests: GatewayRequest[] = [];
  mswServer.use(
    http.post(`${GATEWAY_URL}/${route}`, async ({ request }) => {
      requests.push({
        modelId:
          request.headers.get("ai-language-model-id") ??
          request.headers.get("ai-model-id"),
        body: (await request.json()) as Record<string, unknown>,
      });
      return answer();
    }),
  );
  return requests;
}

/** A language model answer, in the shape that AI Gateway returns. */
function generated(
  text: string,
  finishReason: string,
  usage: {
    input: number;
    cacheRead: number;
    cacheWrite?: number;
    output: number;
    reasoning: number;
  },
): Response {
  const cacheWrite = usage.cacheWrite ?? 0;
  return HttpResponse.json({
    content: [{ type: "text", text }],
    finishReason: { unified: finishReason, raw: finishReason },
    usage: {
      inputTokens: {
        total: usage.input,
        noCache: usage.input - usage.cacheRead - cacheWrite,
        cacheRead: usage.cacheRead,
        cacheWrite,
      },
      outputTokens: {
        total: usage.output,
        text: usage.output - usage.reasoning,
        reasoning: usage.reasoning,
      },
    },
    warnings: [],
  });
}

/** An AI Gateway error answer. */
function gatewayError(status: number, message: string): Response {
  return HttpResponse.json(
    { error: { message, type: "internal_server_error" } },
    // The SDK retries a 5xx after this delay instead of seconds.
    { status, headers: { "retry-after-ms": "1" } },
  );
}

const OK_USAGE = { input: 10, cacheRead: 0, output: 3, reasoning: 0 };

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
    completeSimple.mockImplementation(async (_model, _context, options) => {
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
    });

    const { completeText, GEN_AI_PROVIDER_NAME } =
      await import("@/chat/pi/client");
    const { runWithConversationPrivacy } =
      await import("@/chat/conversation-privacy");

    const result = await runWithConversationPrivacy("public", () =>
      completeText({
        gatewayApiKey,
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
    expect(completeSimple).toHaveBeenCalledWith(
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
    completeSimple.mockResolvedValue({
      content: [{ type: "text", text: "private answer" }],
      stopReason: "stop",
      usage: { input: 12, output: 4, totalTokens: 16 },
    });

    const { completeText } = await import("@/chat/pi/client");

    await completeText({
      gatewayApiKey,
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
    completeSimple.mockResolvedValue({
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
      gatewayApiKey,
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
        gatewayApiKey,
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
    const requests = answerGateway("language-model", () =>
      generated('{"ok":true}', "stop", {
        input: 10,
        cacheRead: 2,
        cacheWrite: 1,
        output: 3,
        reasoning: 1,
      }),
    );

    const { completeObject } = await import("@/chat/pi/client");
    const result = await completeObject({
      gatewayApiKey,
      modelId: "openai/gpt-4o-mini",
      schema: z.object({ ok: z.boolean() }),
      prompt: "return json",
      system: "structured only",
    });

    expect(result.object).toEqual({ ok: true });
    expect(result.costUsd).toBeCloseTo(0.000003, 12);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.modelId).toBe("openai/gpt-4o-mini");
    expect(requests[0]?.body).toMatchObject({
      prompt: [
        { role: "system", content: "structured only" },
        { role: "user", content: [{ type: "text", text: "return json" }] },
      ],
      responseFormat: { type: "json" },
    });
    expect(spanAttributes()).toEqual(
      expect.objectContaining({
        "gen_ai.response.finish_reasons": ["stop"],
        "gen_ai.usage.input_tokens": 10,
        "gen_ai.usage.cache_read.input_tokens": 2,
        "gen_ai.usage.cache_creation.input_tokens": 1,
        "gen_ai.usage.output_tokens": 3,
        "gen_ai.usage.reasoning.output_tokens": 1,
      }),
    );
  });

  it("keeps a successful object when cost estimation fails", async () => {
    answerGateway("language-model", () =>
      generated('{"ok":true}', "stop", OK_USAGE),
    );
    const { completeObject } = await import("@/chat/pi/client");
    // A model outside the catalog has no pricing.
    const result = await completeObject({
      gatewayApiKey,
      modelId: "plugin/custom",
      schema: z.object({ ok: z.boolean() }),
      prompt: "return json",
    });

    expect(result).toEqual({ object: { ok: true } });
  });

  it("rethrows retryable object provider failures without capturing", async () => {
    answerGateway("language-model", () =>
      gatewayError(502, "Anthropic stream ended before message_stop"),
    );

    const { completeObject } = await import("@/chat/pi/client");

    await expect(
      completeObject({
        gatewayApiKey,
        modelId: "openai/gpt-4o-mini",
        schema: z.object({ ok: z.boolean() }),
        prompt: "return json",
      }),
    ).rejects.toThrow("AI provider error: network");
    expect(reportedFailures()).toEqual([]);
  });

  it("classifies invalid structured output without capturing it or its text", async () => {
    answerGateway("language-model", () =>
      generated("model output", "stop", OK_USAGE),
    );

    const { completeObject } = await import("@/chat/pi/client");

    await expect(
      completeObject({
        gatewayApiKey,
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
    // Reasoning used most of the budget, so the JSON stops partway through.
    const requests = answerGateway("language-model", () =>
      generated('{"ok": tr', "length", {
        input: 100,
        cacheRead: 0,
        output: 8_500,
        reasoning: 8_495,
      }),
    );

    const { completeObject } = await import("@/chat/pi/client");

    await expect(
      completeObject({
        gatewayApiKey,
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
    expect(requests[0]?.body["maxOutputTokens"]).toBe(8_500);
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
    const requests = answerGateway("language-model", () =>
      generated('{"ok":true}', "stop", OK_USAGE),
    );

    const { completeObject } = await import("@/chat/pi/client");
    await completeObject({
      gatewayApiKey,
      modelId,
      schema: z.object({ ok: z.boolean() }),
      prompt: "return json",
      maxTokens: 2_500,
    });

    expect(requests[0]?.body["maxOutputTokens"]).toBe(maxOutputTokens);
  });

  it("records embedding usage and dimensions on the embedding span", async () => {
    answerGateway("embedding-model", () =>
      HttpResponse.json({
        embeddings: [
          [0.1, 0.2, 0.3],
          [0.4, 0.5, 0.6],
        ],
        usage: { tokens: 8 },
      }),
    );

    const { embedTexts } = await import("@/chat/pi/client");
    const result = await embedTexts({
      gatewayApiKey,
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
    const requests = answerGateway("embedding-model", () =>
      HttpResponse.json({
        embeddings: [[0.1, 0.2, 0.3]],
        usage: { tokens: 8 },
      }),
    );

    const { embedTexts } = await import("@/chat/pi/client");
    await embedTexts({
      gatewayApiKey,
      inputType: "query",
      modelId: "voyage/voyage-4-lite",
      texts: ["one"],
    });
    await embedTexts({
      gatewayApiKey,
      inputType: "query",
      modelId: "openai/text-embedding-3-small",
      texts: ["one"],
    });

    expect(requests[0]?.body).toMatchObject({
      providerOptions: { voyage: { inputType: "query" } },
    });
    expect(requests[1]?.body).not.toHaveProperty("providerOptions");
  });

  it("leaves embedding cost unknown for models without a verified rate", async () => {
    answerGateway("embedding-model", () =>
      HttpResponse.json({
        embeddings: [[0.1, 0.2, 0.3]],
        usage: { tokens: 8 },
      }),
    );

    const { embedTexts } = await import("@/chat/pi/client");
    const result = await embedTexts({
      gatewayApiKey,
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
    answerGateway("embedding-model", () =>
      HttpResponse.json({
        embeddings: [[0.1], [0.2, 0.3]],
        usage: { tokens: 8 },
      }),
    );

    const { embedTexts } = await import("@/chat/pi/client");

    await expect(
      embedTexts({
        gatewayApiKey,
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
    // AI Gateway sorts by score and reports cost as a decimal string.
    answerGateway("reranking-model", () =>
      HttpResponse.json({
        providerMetadata: { gateway: { cost: "0.0000074" } },
        ranking: [
          { index: 1, relevanceScore: 0.9 },
          { index: 0, relevanceScore: 0.2 },
        ],
      }),
    );

    const { rerankTexts } = await import("@/chat/pi/client");
    const result = await rerankTexts({
      gatewayApiKey,
      documents: ["one", "two"],
      modelId: "voyage/rerank-2.5-lite",
      query: "which one",
    });

    expect(result).toEqual({ costUsd: 0.0000074, scores: [0.2, 0.9] });
    expect(spanAttributes()["app.cost.total_usd"]).toBe(0.0000074);
  });

  it("records decision content only in public Conversations", async () => {
    answerGateway("decision-model", () =>
      HttpResponse.json({
        answers: { reply: { type: "boolean", probability: 0.9 } },
        usage: {},
      }),
    );
    const { completeDecision } = await import("@/chat/pi/client");
    const { runWithConversationPrivacy } =
      await import("@/chat/conversation-privacy");
    const call = () =>
      completeDecision({
        gatewayApiKey,
        modelId: "typesafe-ai/jev",
        state: "thread text",
        questions: {
          reply: { type: "boolean", instructions: "Should Junior reply?" },
        },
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
    const requests = answerGateway("transcription-model", () =>
      HttpResponse.json({
        durationInSeconds: 30,
        language: "eng",
        providerMetadata: {
          gateway: { cost: "0.00183336", generationId: "gen_1" },
        },
        segments: [{ endSecond: 0.7, startSecond: 0.1, text: "Hello" }],
        text: "Hello",
      }),
    );

    const { transcribeFromUrl } = await import("@/chat/pi/transcription");
    const result = await transcribeFromUrl({
      gatewayApiKey,
      modelId: "elevenlabs/scribe-v2",
      sourceUrl: SIGNED_URL,
    });

    expect(result).toEqual({
      costUsd: 0.00183336,
      durationSeconds: 30,
      entries: [{ kind: "speech", startSeconds: 0.1, text: "Hello" }],
      language: "eng",
    });
    expect(requests[0]?.body).toMatchObject({
      audio: "",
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
    answerGateway("transcription-model", () =>
      HttpResponse.json(
        {
          error: {
            message:
              "File is corrupted. Please ensure it is playable audio. (invalid_audio)",
            type: "invalid_request_error",
          },
        },
        { status: 400 },
      ),
    );

    const { NoAudioError, transcribeFromUrl } =
      await import("@/chat/pi/transcription");

    await expect(
      transcribeFromUrl({
        gatewayApiKey,
        modelId: "elevenlabs/scribe-v2",
        sourceUrl: SIGNED_URL,
      }),
    ).rejects.toBeInstanceOf(NoAudioError);
    expect(spanAttributes()["error.type"]).toBe("invalid_audio");
    expect(sentry.events).toEqual([]);
  });
});
