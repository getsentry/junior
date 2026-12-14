/**
 * The "Enabled providers" admin setting: which upstream providers AI Gateway
 * may route Junior's chat calls to.
 *
 * AI Gateway can serve one model from several providers, each with its own
 * prompt cache. An Admin can keep calls on fewer providers so they stay on
 * one cache. Calls then fail instead of falling back when those providers
 * are down. By default every provider is enabled and no filter is sent.
 */
import type { AppContext } from "@/app/context-types";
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
// The endpoints list names Claude on Vertex `vertexAnthropic`, but `only`
// takes the provider slug `vertex`.
const PROVIDER_SLUGS: Readonly<Record<string, string>> = {
  vertexAnthropic: "vertex",
};

// Every model call reads the setting and the served providers. Local copies
// keep a model call free of state reads and fetches while they are fresh. A
// miss stores the pending read, so concurrent calls share it. Each app holds
// its own copies, so one app never reads another app's setting.
const LOCAL_TTL_MS = 60_000;

type LocalEntry<T> = { value: Promise<T>; expiresAtMs: number };

/** One app's local copies of the setting and of the served providers. */
export type GatewayProviderCopies = {
  enabled: Map<string, LocalEntry<string[] | null>>;
  served: Map<string, LocalEntry<string[]>>;
};

type GatewayApp = Pick<AppContext, "state" | "gatewayProviderCopies">;

/** Create the empty local copies that one app holds. */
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
  // A failed read is not kept, so the next call tries again.
  value.catch(() => {
    if (entries.get(key)?.value === value) entries.delete(key);
  });
  return value;
}

const enabledProvidersSchema = z.array(z.string());
// Pi passes the Messages request body as `unknown`. Keep every field, and
// read only the provider options that this module extends.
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

/** Read the enabled providers. Null means every provider is enabled. */
export async function readEnabledProviders(
  state: StateAdapter,
): Promise<string[] | null> {
  const stored = await state.get(ENABLED_PROVIDERS_KEY);
  return stored === null ? null : enabledProvidersSchema.parse(stored);
}

/**
 * Save the enabled providers. Null enables every provider again.
 *
 * Model calls of `app` see the change right away. Other processes see it
 * when their local copy expires.
 */
export async function saveEnabledProviders(
  app: GatewayApp,
  enabled: readonly string[] | null,
): Promise<void> {
  if (enabled === null) {
    await app.state.delete(ENABLED_PROVIDERS_KEY);
  } else {
    await app.state.set(ENABLED_PROVIDERS_KEY, [...new Set(enabled)].sort());
  }
  // Clear after the write, so a read that started before it is dropped too.
  app.gatewayProviderCopies.enabled.clear();
}

async function fetchServedProviders(modelId: string): Promise<string[]> {
  const path = modelId.split("/").map(encodeURIComponent).join("/");
  const response = await fetch(`${MODEL_ENDPOINTS_URL}/${path}/endpoints`, {
    signal: AbortSignal.timeout(ENDPOINTS_TIMEOUT_MS),
  });
  // The gateway does not know the model, so no provider serves it.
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

/** List the providers that AI Gateway can route one model to. */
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

// The AI Gateway `only` list for one model call, if any.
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
    // Unfiltered is the default routing, so a failed lookup never breaks a
    // call. The call may reach a provider with a cold cache.
    logWarn("ai.gateway.served_providers.failed", {
      "gen_ai.request.model": modelId,
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
  return gatewayOnlyProviders(enabled, served);
}

/** Set the AI Gateway `only` list of a Messages request body. */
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

// The enabled providers in the caller's own `only` list. When the caller
// sent none of them, the enabled providers.
function onlyWithinEnabled(payload: unknown, enabled: string[]): string[] {
  const requested =
    messagesBodySchema.parse(payload).providerOptions?.gateway?.only;
  const kept = requested?.filter((provider) => enabled.includes(provider));
  return kept?.length ? kept : enabled;
}

/**
 * Wrap a Pi Messages stream so each request body carries the `only` list of
 * the enabled providers that `app` stores. AI Gateway reads it from
 * `providerOptions.gateway.only` in the Messages API body. A caller's own
 * `only` list keeps only its enabled providers.
 */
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
    // Keep every option that the caller passed. It can pass none.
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
