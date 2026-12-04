import { http, HttpResponse } from "msw";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { createWebSearchTool } from "@/chat/tools/web/search";
import { VERCEL_DEPLOYMENT_OIDC_TOKEN } from "../../msw/handlers/workload-identity";
import { mswServer } from "../../msw/server";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext();

const LANGUAGE_MODEL_URL = "https://ai-gateway.vercel.sh/v4/ai/language-model";

/** One AI Gateway language model request. */
interface SearchRequest {
  authorization: string | null;
  modelId: string | null;
  body: Record<string, unknown>;
  signal: AbortSignal;
}

/**
 * Answer every AI Gateway language model call with `answer`. Returns the
 * requests that it received.
 */
function answerSearch(
  answer: () => Response | Promise<Response>,
): SearchRequest[] {
  const requests: SearchRequest[] = [];
  mswServer.use(
    http.post(LANGUAGE_MODEL_URL, async ({ request }) => {
      requests.push({
        authorization: request.headers.get("authorization"),
        modelId: request.headers.get("ai-language-model-id"),
        body: (await request.json()) as Record<string, unknown>,
        signal: request.signal,
      });
      return await answer();
    }),
  );
  return requests;
}

/** A parallel search answer with these results, as AI Gateway returns it. */
function searched(
  results: Array<Record<string, unknown>>,
  providerMetadata?: Record<string, unknown>,
): Response {
  return HttpResponse.json({
    content: [
      {
        type: "tool-call",
        toolCallId: "call_1",
        toolName: "parallelSearch",
        input: "{}",
        providerExecuted: true,
      },
      {
        type: "tool-result",
        toolCallId: "call_1",
        toolName: "parallelSearch",
        result: { search_id: "search_1", results },
      },
    ],
    finishReason: { unified: "tool-calls", raw: "tool_use" },
    usage: {
      inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 3, text: 3, reasoning: 0 },
    },
    warnings: [],
    ...(providerMetadata ? { providerMetadata } : undefined),
  });
}

/** An AI Gateway error answer. */
function gatewayError(status: number, type: string, message: string): Response {
  return HttpResponse.json({ error: { message, type } }, { status });
}

// A search that never answers, so the tool times out.
const neverAnswers = () => new Promise<Response>(() => {});

describe("createWebSearchTool", () => {
  const defaultModelId = "openai/gpt-5.4";

  beforeEach(() => {
    vi.stubEnv("AI_GATEWAY_API_KEY", "gateway-key");
  });

  afterEach(async () => {
    vi.useRealTimers();
  });

  it("uses AI Gateway parallel search, maps tool results, and records the cost", async () => {
    const conversationId = "local:test:web-search-cost";
    await testApp().stores.conversations.recordActivity({
      destination: { platform: "local", conversationId },
      conversationId,
      nowMs: 1_000,
      source: "internal",
    });
    const requests = answerSearch(() =>
      searched(
        [
          {
            title: "Vercel AI Gateway",
            url: "https://vercel.com/docs/ai-gateway",
            excerpt: "Gateway docs",
          },
        ],
        { gateway: { cost: "0.0125" } },
      ),
    );

    const tool = createWebSearchTool(testApp(), "anthropic/claude-sonnet-4.6", {
      conversationId,
    });
    if (typeof tool.execute !== "function") {
      throw new Error("webSearch execute function missing");
    }

    const result = await tool.execute(
      { query: "vercel ai gateway", max_results: 2 },
      {},
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      authorization: "Bearer gateway-key",
      modelId: "anthropic/claude-sonnet-4.6",
      body: {
        prompt: [
          {
            role: "user",
            content: [{ type: "text", text: "vercel ai gateway" }],
          },
        ],
        tools: [
          {
            type: "provider",
            id: "gateway.parallel_search",
            name: "parallelSearch",
            args: { mode: "agentic", maxResults: 2 },
          },
        ],
        toolChoice: { type: "tool", toolName: "parallelSearch" },
      },
    });
    expect(result).toEqual({
      model: "anthropic/claude-sonnet-4.6",
      query: "vercel ai gateway",
      result_count: 1,
      results: [
        {
          title: "Vercel AI Gateway",
          url: "https://vercel.com/docs/ai-gateway",
          snippet: "Gateway docs",
        },
      ],
    });
    const events = await testApp().stores.events.loadHistory(conversationId);
    expect(events.map((event) => event.data)).toEqual([
      {
        type: "structured_event",
        namespace: "junior",
        name: "web_search",
        version: 1,
        content: { costUsd: 0.0125 },
      },
    ]);
  });

  it("passes the shared OIDC credential into the gateway provider", async () => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", VERCEL_DEPLOYMENT_OIDC_TOKEN);
    const requests = answerSearch(() => searched([]));

    const tool = createWebSearchTool(testApp(), defaultModelId, {
      owner: "none",
    });
    if (typeof tool.execute !== "function") {
      throw new Error("webSearch execute function missing");
    }

    await tool.execute({ query: "oidc query" }, {});

    expect(requests[0]?.authorization).toBe(
      `Bearer ${VERCEL_DEPLOYMENT_OIDC_TOKEN}`,
    );
  });

  it("propagates AI SDK errors", async () => {
    answerSearch(() =>
      gatewayError(
        400,
        "invalid_request_error",
        'Invalid input: expected "function"',
      ),
    );

    const tool = createWebSearchTool(testApp(), defaultModelId, {
      owner: "none",
    });
    if (typeof tool.execute !== "function") {
      throw new Error("webSearch execute function missing");
    }

    await expect(tool.execute({ query: "test query" }, {})).rejects.toThrow(
      'Invalid input: expected "function"',
    );
  });

  it("throws when search times out", async () => {
    vi.useFakeTimers();
    answerSearch(neverAnswers);

    const tool = createWebSearchTool(testApp(), defaultModelId, {
      owner: "none",
    });
    if (typeof tool.execute !== "function") {
      throw new Error("webSearch execute function missing");
    }

    const pending = Promise.resolve(tool.execute({ query: "test query" }, {}));
    const settled = pending.then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(settled).resolves.toMatchObject({
      message: "webSearch timed out",
    });
    vi.useRealTimers();
  });

  it("aborts the search request on timeout", async () => {
    vi.useFakeTimers();
    const requests = answerSearch(neverAnswers);

    const tool = createWebSearchTool(testApp(), defaultModelId, {
      owner: "none",
    });
    if (typeof tool.execute !== "function") {
      throw new Error("webSearch execute function missing");
    }

    const pending = Promise.resolve(tool.execute({ query: "slow query" }, {}));
    const settled = pending.then(
      () => undefined,
      (error: unknown) => error,
    );
    // Credential resolution is async before the request starts.
    await vi.waitFor(() => expect(requests[0]?.signal.aborted).toBe(false));
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(settled).resolves.toMatchObject({
      message: "webSearch timed out",
    });
    expect(requests[0]?.signal.aborted).toBe(true);
    vi.useRealTimers();
  });

  it("does not abort signal on successful search", async () => {
    const requests = answerSearch(() => searched([]));

    const tool = createWebSearchTool(testApp(), defaultModelId, {
      owner: "none",
    });
    if (typeof tool.execute !== "function") {
      throw new Error("webSearch execute function missing");
    }

    await tool.execute({ query: "fast query" }, {});
    expect(requests[0]?.signal.aborted).toBe(false);
  });

  it("still reports timeout even if abort signal cleanup throws", async () => {
    vi.useFakeTimers();
    const brokenController = new AbortController();
    const originalAbort = brokenController.abort.bind(brokenController);
    brokenController.abort = () => {
      originalAbort();
      throw new Error("abort listener blew up");
    };

    // The tool's controller is the first one that the search makes. Only it
    // breaks, so the fetch below aborts as usual.
    const originalAC = globalThis.AbortController;
    let handedOut = false;
    globalThis.AbortController = class extends originalAC {
      constructor() {
        super();
        if (handedOut) return;
        handedOut = true;
        return brokenController;
      }
    };
    onTestFinished(() => {
      globalThis.AbortController = originalAC;
    });

    answerSearch(neverAnswers);

    const tool = createWebSearchTool(testApp(), defaultModelId, {
      owner: "none",
    });
    if (typeof tool.execute !== "function") {
      throw new Error("webSearch execute function missing");
    }

    const pending = Promise.resolve(tool.execute({ query: "boom query" }, {}));
    const settled = pending.then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(settled).resolves.toMatchObject({
      message: "webSearch timed out",
    });
    expect(brokenController.signal.aborted).toBe(true);

    vi.useRealTimers();
  });

  it("propagates authentication failures", async () => {
    answerSearch(() =>
      gatewayError(401, "authentication_error", "No authentication provided."),
    );

    const tool = createWebSearchTool(testApp(), defaultModelId, {
      owner: "none",
    });
    if (typeof tool.execute !== "function") {
      throw new Error("webSearch execute function missing");
    }

    await expect(tool.execute({ query: "test" }, {})).rejects.toThrow(
      "Unauthenticated request to AI Gateway",
    );
  });
});
