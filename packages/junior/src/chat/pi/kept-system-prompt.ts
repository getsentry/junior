import { createHash } from "node:crypto";
import { promisify } from "node:util";
import {
  constants as zlibConstants,
  zstdCompress as zstdCompressCallback,
  zstdDecompress as zstdDecompressCallback,
} from "node:zlib";
import { lazyStream } from "@earendil-works/pi-ai/api/lazy";
import type {
  AssistantMessage,
  AssistantMessageEvent,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai/compat";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { withGatewayOnly } from "@/chat/gateway-providers/routing";
import { logWarn } from "@/chat/logging";
import * as Sentry from "@/chat/sentry";
import { createAssistantProviderError } from "@/chat/services/provider-error";
import { gatewayFinalProvider } from "./gateway-routing-attributes";
import { providerCacheTtlMs } from "./prompt-cache-ttl";
import type { ModelStream } from "./model-streams";

const zstdCompress = promisify(zstdCompressCallback);
const zstdDecompress = promisify(zstdDecompressCallback);
const ZSTD_PARAMS = {
  params: { [zlibConstants.ZSTD_c_compressionLevel]: 1 },
};

const keptKey = (sessionId: string, head: string) =>
  `junior:kept_system_prompt:${sessionId}:${head}`;

const keptSchema = z.object({
  systemPrompt: z.string(),
  provider: z.string().optional(),
});
type Kept = z.infer<typeof keptSchema>;

const UNSERVED_KINDS = new Set(["rate_limit", "capacity", "server"]);
const NO_ALLOWED_PROVIDER_STATUSES = new Set([400, 403]);
const PROVIDER_PATTERN = /\bproviders?\b/i;

function logFailure(error: unknown) {
  logWarn("model.kept_system_prompt.failed", {
    "exception.message": error instanceof Error ? error.message : String(error),
  });
}

async function readKept(
  app: Pick<AppContext, "state">,
  key: string,
): Promise<Kept | undefined> {
  const stored = await app.state.get(key);
  if (typeof stored !== "string") return undefined;
  const json = await zstdDecompress(Buffer.from(stored, "base64"));
  return keptSchema.parse(JSON.parse(json.toString()));
}

async function writeKept(
  app: Pick<AppContext, "state">,
  key: string,
  ttlMs: number,
  kept: Kept,
): Promise<void> {
  const json = Buffer.from(JSON.stringify(kept));
  const compressed = await zstdCompress(json, ZSTD_PARAMS);
  await app.state.set(key, compressed.toString("base64"), ttlMs);
}

async function* keepWhenAnswered(
  events: AsyncIterable<AssistantMessageEvent>,
  keep: () => Promise<void>,
): AsyncIterable<AssistantMessageEvent> {
  for await (const event of events) {
    if (event.type === "done") await keep().catch(logFailure);
    yield event;
  }
}

function providerCouldNotServe(message: AssistantMessage): boolean {
  const error = createAssistantProviderError(message);
  return (
    UNSERVED_KINDS.has(error.kind) ||
    (error.status !== undefined &&
      NO_ALLOWED_PROVIDER_STATUSES.has(error.status) &&
      PROVIDER_PATTERN.test(message.errorMessage ?? ""))
  );
}

async function* withProviderFallback(
  events: AsyncIterable<AssistantMessageEvent>,
  fallback: () => AsyncIterable<AssistantMessageEvent>,
): AsyncIterable<AssistantMessageEvent> {
  let first = true;
  for await (const event of events) {
    if (
      first &&
      event.type === "error" &&
      event.reason === "error" &&
      providerCouldNotServe(event.error)
    ) {
      yield* fallback();
      return;
    }
    first = false;
    yield event;
  }
}

function setChatSpanAttributes(attributes: Record<string, string | boolean>) {
  const span = Sentry.getActiveSpan();
  if (
    span &&
    Sentry.spanToJSON(span).attributes["sentry.op"] === "gen_ai.chat"
  ) {
    span.setAttributes(attributes);
  }
}

type Route = { provider?: string; fallback?: boolean };

function routedOptions(
  options: SimpleStreamOptions | undefined,
  { provider, fallback }: Route,
  onServed: (provider: string) => void,
): SimpleStreamOptions {
  return {
    ...options,
    onPayload: async (payload, model) => {
      const replaced = await options?.onPayload?.(payload, model);
      if (fallback) {
        setChatSpanAttributes({ "app.ai.gateway.sticky_fallback": true });
      }
      if (!provider) return replaced;
      setChatSpanAttributes({ "app.ai.gateway.sticky_provider": provider });
      return withGatewayOnly(replaced ?? payload, [provider]);
    },
    onProviderStreamEvent: async (event, model) => {
      const served = gatewayFinalProvider(event);
      if (served) onServed(served);
      await options?.onProviderStreamEvent?.(event, model);
    },
  };
}

export function withKeptSystemPrompt(
  app: Pick<AppContext, "state">,
  stream: ModelStream,
): ModelStream {
  return (model, context, options) => {
    const ttlMs = providerCacheTtlMs(model.id);
    const sessionId = options?.sessionId;
    const [first] = context.messages;
    if (!ttlMs || !sessionId || !first || context.systemPrompt === undefined) {
      return stream(model, context, options);
    }
    const current = context.systemPrompt;
    const head = createHash("sha256")
      .update(JSON.stringify(first))
      .digest("hex");
    return lazyStream(
      model,
      async () => {
        const key = keptKey(sessionId, head);
        const kept = await readKept(app, key).catch(logFailure);
        const systemPrompt = kept?.systemPrompt ?? current;
        const send = (route: Route) => {
          let served: string | undefined;
          const routed = routedOptions(options, route, (provider) => {
            served = provider;
          });
          return keepWhenAnswered(
            stream(model, { ...context, systemPrompt }, routed),
            () =>
              writeKept(app, key, ttlMs, { systemPrompt, provider: served }),
          );
        };
        const provider = kept?.provider;
        return provider
          ? withProviderFallback(send({ provider }), () =>
              send({ fallback: true }),
            )
          : send({});
      },
      undefined,
      options?.signal,
    );
  };
}
