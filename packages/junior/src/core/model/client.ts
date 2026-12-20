import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  Context,
  Model,
  SimpleStreamOptions,
  ThinkingLevel,
} from "@earendil-works/pi-ai";
import {
  classifyFailure,
  providerErrorBodySchema,
  retryAfterMs,
  type ModelFailure,
  type RequestObservation,
} from "@/core/model/failure";
import type { SpanAttributes } from "@/core/telemetry";

export type SendModelRequest = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

export type ModelSettings = {
  id: string;
  reasoning: ThinkingLevel | "none";
  recordContent: boolean;
  refusalFallbackId: string | null;
};

export type ModelRequest = {
  model: ModelSettings;
  session: string;
  context: Context;
  maxOutputTokens?: number;
  spanAttributes?: SpanAttributes;
};

export type ModelReply = {
  message: AssistantMessage;
  failure?: ModelFailure;
};

export type ModelRequestTelemetry = <T>(
  request: ModelRequest,
  failureOf: (message: AssistantMessage) => ModelFailure | undefined,
  send: () => T,
) => T;

export type ModelClient = {
  complete: (request: ModelRequest, signal: AbortSignal) => Promise<ModelReply>;
};

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "Error";
}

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

export function modelClient(dependencies: {
  apiKey: () => Promise<string>;
  resolveModel: (id: string) => Model<Api>;
  send: SendModelRequest;
  telemetry: ModelRequestTelemetry;
  fetch?: typeof fetch;
}): ModelClient {
  return {
    complete: async (request, signal) => {
      const { model, session, context, maxOutputTokens } = request;
      const observed: RequestObservation = {};
      const failureOf = (message: AssistantMessage) =>
        !signal.aborted &&
        (message.stopReason === "error" || message.stopReason === "aborted")
          ? classifyFailure(observed, message)
          : undefined;
      const resolved = dependencies.resolveModel(model.id);
      const options: SimpleStreamOptions = {
        apiKey: await dependencies.apiKey(),
        sessionId: session,
        reasoning: model.reasoning === "none" ? undefined : model.reasoning,
        ...(maxOutputTokens === undefined
          ? undefined
          : { maxTokens: maxOutputTokens }),
        signal,
        fetch: observingFetch(dependencies.fetch ?? globalThis.fetch, observed),
      };
      const stream = await dependencies.telemetry(request, failureOf, () =>
        dependencies.send(resolved, context, options),
      );
      for await (const _event of stream) {
      }
      const message: AssistantMessage = {
        ...(await stream.result()),
        thinkingLevel: model.reasoning === "none" ? "off" : model.reasoning,
      };
      const failure = failureOf(message);
      return failure ? { message, failure } : { message };
    },
  };
}
