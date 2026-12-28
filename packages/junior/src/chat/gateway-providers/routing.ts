import type { BaseContext } from "@/base-context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { StateAdapter } from "chat";
import * as z from "zod";
import { logWarn } from "@/chat/logging";
import type { Api, Model, StreamOptions } from "@earendil-works/pi-ai/compat";
import { createCache } from "@/chat/state/cache";
import { gatewayOnlyProviders } from "./rule";

const ENABLED_PROVIDERS_KEY = "junior:gateway:enabled_providers";
const MODEL_ENDPOINTS_URL = "https://ai-gateway.vercel.sh/v1/models";
const SERVED_PROVIDERS_CACHE_NAMESPACE = "gateway-served-providers";
const SERVED_PROVIDERS_TTL_MS = 60 * 60 * 1000;
const ENDPOINTS_TIMEOUT_MS = 5_000;
const PROVIDER_SLUGS: Readonly<Record<string, string>> = {
  vertexAnthropic: "vertex",
};

const LOCAL_TTL_MS = 60_000;

type LocalEntry<T> = { value: Promise<T>; expiresAtMs: number };

export type GatewayProviderCopies = {
  enabled: Map<string, LocalEntry<string[] | null>>;
  served: Map<string, LocalEntry<string[]>>;
};

type GatewayApp = Pick<BaseContext, "state"> & GatewayProvidersContext;

export function createGatewayProviderCopies(): GatewayProviderCopies {
  return { enabled: new Map(), served: new Map() };
}

function readLocal<T>(
  entries: Map<string, LocalEntry<T>>,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const entry = entries.get(key);
  if (entry && entry.expiresAtMs > Date.now()) return entry.value;
  const value = load();
  entries.set(key, { value, expiresAtMs: Date.now() + LOCAL_TTL_MS });
  value.catch(() => {
    if (entries.get(key)?.value === value) entries.delete(key);
  });
  return value;
}

const enabledProvidersSchema = z.array(z.string());
const messagesBodySchema = z.looseObject({
  providerOptions: z
    .looseObject({
      gateway: z
        .looseObject({ only: z.array(z.string()).optional() })
        .optional(),
    })
    .optional(),
});
const modelEndpointsSchema = z.object({
  data: z.object({
    endpoints: z.array(z.object({ provider_name: z.string() })),
  }),
});

export async function readEnabledProviders(
  state: StateAdapter,
): Promise<string[] | null> {
  const stored = await state.get(ENABLED_PROVIDERS_KEY);
  return stored === null ? null : enabledProvidersSchema.parse(stored);
}

export async function saveEnabledProviders(
  app: GatewayApp,
  enabled: readonly string[] | null,
): Promise<void> {
  if (enabled === null) {
    await app.state.delete(ENABLED_PROVIDERS_KEY);
  } else {
    await app.state.set(ENABLED_PROVIDERS_KEY, [...new Set(enabled)].sort());
  }
  app.gatewayProviderCopies.enabled.clear();
}

async function fetchServedProviders(modelId: string): Promise<string[]> {
  const path = modelId.split("/").map(encodeURIComponent).join("/");
  const response = await fetch(`${MODEL_ENDPOINTS_URL}/${path}/endpoints`, {
    signal: AbortSignal.timeout(ENDPOINTS_TIMEOUT_MS),
  });
  if (response.status === 404) return [];
  if (!response.ok) {
    throw new Error(`AI Gateway endpoints returned ${response.status}`);
  }
  const { data } = modelEndpointsSchema.parse(await response.json());
  const slugs = data.endpoints.map(
    ({ provider_name }) => PROVIDER_SLUGS[provider_name] ?? provider_name,
  );
  return [...new Set(slugs)];
}

export async function readServedProviders(
  state: StateAdapter,
  modelId: string,
): Promise<string[]> {
  return await createCache(state, SERVED_PROVIDERS_CACHE_NAMESPACE).getOrLoad(
    modelId,
    async () => ({
      value: await fetchServedProviders(modelId),
      ttlMs: SERVED_PROVIDERS_TTL_MS,
    }),
  );
}

async function gatewayOnlyForModel(
  app: GatewayApp,
  modelId: string,
): Promise<string[] | undefined> {
  const copies = app.gatewayProviderCopies;
  const enabled = await readLocal(copies.enabled, "enabled", () =>
    readEnabledProviders(app.state),
  );
  if (enabled === null) return undefined;
  let served: string[];
  try {
    served = await readLocal(copies.served, modelId, () =>
      readServedProviders(app.state, modelId),
    );
  } catch (error) {
    logWarn("ai.gateway.served_providers.failed", {
      "gen_ai.request.model": modelId,
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
  return gatewayOnlyProviders(enabled, served);
}

export function withGatewayOnly(payload: unknown, only: string[]) {
  const body = messagesBodySchema.parse(payload);
  return {
    ...body,
    providerOptions: {
      ...body.providerOptions,
      gateway: { ...body.providerOptions?.gateway, only },
    },
  };
}

function onlyWithinEnabled(payload: unknown, enabled: string[]): string[] {
  const requested =
    messagesBodySchema.parse(payload).providerOptions?.gateway?.only;
  const kept = requested?.filter((provider) => enabled.includes(provider));
  return kept?.length ? kept : enabled;
}

export function withEnabledGatewayProviders<
  TModel extends Pick<Model<"anthropic-messages">, "id">,
  TContext,
  TOptions extends StreamOptions,
  TResult,
>(
  app: GatewayApp,
  stream: (model: TModel, context: TContext, options?: TOptions) => TResult,
): (model: TModel, context: TContext, options?: TOptions) => TResult {
  return (model, context, options) =>
    stream(
      model,
      context,
      Object.assign({}, options, {
        onPayload: async (payload: unknown, payloadModel: Model<Api>) => {
          const replaced = await options?.onPayload?.(payload, payloadModel);
          const body = replaced ?? payload;
          const enabled = await gatewayOnlyForModel(app, model.id);
          return enabled
            ? withGatewayOnly(body, onlyWithinEnabled(body, enabled))
            : replaced;
        },
      }),
    );
}
