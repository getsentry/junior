// The model calls of core. The host builds one client from its credentials
// and model catalog, and passes it to the Turn engine. Each request carries
// its own settings, so one client serves every Turn.
import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  CacheRetention,
  Context,
  Model,
  SimpleStreamOptions,
  ThinkingLevel,
} from "@earendil-works/pi-ai";
import {
  classifyFailure,
  modelFailureAttributes,
  providerErrorBodySchema,
  retryAfterMs,
  type ModelFailure,
  type RequestObservation,
} from "@/core/model/failure";
import { responseTiming } from "@/core/model/span";
import type {
  EngineTracer,
  FailableSpan,
  SpanAttributes,
} from "@/core/telemetry";

/** Sends one model request and streams the reply. */
type SendModelRequest = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

/** The model that a Turn uses, and how its requests are recorded. */
export type ModelSettings = {
  id: string;
  /** Pi's reasoning level, or `none` for no reasoning. */
  reasoning: ThinkingLevel | "none";
  /** True when the request's span may record message content. */
  recordContent: boolean;
  /** Pi's prompt cache retention. Unset uses Pi's default. */
  cacheRetention?: CacheRetention;
};

/** One model request. */
export type ModelRequest = {
  model: ModelSettings;
  /** Keeps the requests of one Conversation together, for the prompt cache. */
  session: string;
  context: Context;
  /** Caps the reply's output tokens. */
  maxOutputTokens?: number;
  /** The host's attributes for the request's span. */
  spanAttributes?: SpanAttributes;
};

/**
 * The reply to one model request. `failure` is set when the request failed.
 * A request that the caller's signal aborts has no failure.
 */
export type ModelReply = {
  message: AssistantMessage;
  failure?: ModelFailure;
};

/**
 * The host's part of a request's `gen_ai.chat` span: the attributes of the
 * request and of its reply, and pi's request hooks that add diagnostics.
 */
export type ModelSpans = {
  request: (request: ModelRequest) => SpanAttributes;
  reply: (request: ModelRequest, message: AssistantMessage) => SpanAttributes;
  hooks: (
    span: FailableSpan,
  ) => Pick<
    SimpleStreamOptions,
    "onPayload" | "onResponse" | "onProviderStreamEvent"
  >;
};

/** The model calls that core makes. */
export type ModelClient = {
  /**
   * Makes one model request in a `gen_ai.chat` span. A failed request returns
   * its reply with its failure, and an aborted one returns its reply. It does
   * not retry.
   */
  complete: (request: ModelRequest, signal: AbortSignal) => Promise<ModelReply>;
};

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "Error";
}

// The body of a response, which records the error when reading it fails,
// such as a connection that closes in the middle of a stream.
function observedBody(
  body: ReadableStream<Uint8Array>,
  observed: RequestObservation,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        observed.transportError = errorName(error);
        controller.error(error);
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

// Records the last response that was not a success, and an error that the
// connection threw. Pi turns both into error text, and gives only a success
// to `onResponse`.
function observingFetch(
  base: typeof fetch,
  observed: RequestObservation,
): typeof fetch {
  return async (input, init) => {
    let response: Response;
    try {
      response = await base(input, init);
    } catch (error) {
      observed.transportError = errorName(error);
      throw error;
    }
    if (response.ok) {
      delete observed.errorResponse;
      return response.body
        ? new Response(observedBody(response.body, observed), {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          })
        : response;
    }
    const body = providerErrorBodySchema.safeParse(
      await response
        .clone()
        .json()
        .catch(() => undefined),
    );
    const wait = retryAfterMs(response.headers);
    observed.errorResponse = {
      status: response.status,
      ...(wait !== undefined ? { retryAfterMs: wait } : undefined),
      ...(body.success && body.data.error.type
        ? { errorType: body.data.error.type }
        : undefined),
      ...(body.success && body.data.error.message
        ? { errorMessage: body.data.error.message }
        : undefined),
    };
    return response;
  };
}

/**
 * Builds the model client. `apiKey` runs before each request, because a
 * credential can rotate between requests. `send` sends the request, such as
 * pi-ai's `streamSimple`. `fetch` is the HTTP client that `send` uses.
 * `spans` gives the host's part of each request's span, and `tracer`
 * records it.
 */
export function modelClient(dependencies: {
  apiKey: () => Promise<string>;
  resolveModel: (id: string) => Model<Api>;
  send: SendModelRequest;
  spans: ModelSpans;
  tracer: Pick<EngineTracer, "withSpan">;
  fetch?: typeof fetch;
}): ModelClient {
  return {
    complete: (request, signal) => {
      const { model, session, context, maxOutputTokens } = request;
      return dependencies.tracer.withSpan(
        "gen_ai.chat",
        {
          ...dependencies.spans.request(request),
          ...request.spanAttributes,
        },
        async (span) => {
          const observed: RequestObservation = {};
          const startedAtMs = Date.now();
          const stream = await dependencies.send(
            dependencies.resolveModel(model.id),
            context,
            {
              apiKey: await dependencies.apiKey(),
              sessionId: session,
              // Pi takes no reasoning level to mean none.
              reasoning:
                model.reasoning === "none" ? undefined : model.reasoning,
              ...(maxOutputTokens === undefined
                ? undefined
                : { maxTokens: maxOutputTokens }),
              ...(model.cacheRetention
                ? { cacheRetention: model.cacheRetention }
                : undefined),
              signal,
              fetch: observingFetch(
                dependencies.fetch ?? globalThis.fetch,
                observed,
              ),
              ...dependencies.spans.hooks(span),
            },
          );
          const timing = responseTiming(startedAtMs);
          for await (const event of stream) {
            timing.observe(event);
          }
          // Pi's `thinkingLevel`: the level that this request asked for.
          const message: AssistantMessage = {
            ...(await stream.result()),
            thinkingLevel: model.reasoning === "none" ? "off" : model.reasoning,
          };
          // The caller's abort also errors the connection, so it is not a
          // failure of the model request.
          const failure =
            !signal.aborted &&
            (message.stopReason === "error" || message.stopReason === "aborted")
              ? classifyFailure(observed, message)
              : undefined;
          span.setAttributes({
            ...dependencies.spans.reply(request, message),
            ...timing.attributes(),
            ...(failure
              ? {
                  ...modelFailureAttributes(failure),
                  "error.type": failure.kind,
                }
              : undefined),
          });
          if (failure) {
            span.fail(failure.message);
          }
          return failure ? { message, failure } : { message };
        },
        { spanName: `chat ${model.id}` },
      );
    },
  };
}
