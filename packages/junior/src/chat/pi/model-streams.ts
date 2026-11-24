import type { AppContext } from "@/app/context-types";
import {
  createModels,
  createProvider,
  envApiKeyAuth,
} from "@earendil-works/pi-ai";
import {
  stream as streamAnthropic,
  streamSimple as streamSimpleAnthropic,
} from "@earendil-works/pi-ai/api/anthropic-messages";
import {
  type Api,
  getEnvApiKey,
  type Model,
  streamSimple,
} from "@earendil-works/pi-ai/compat";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { withEnabledGatewayProviders } from "@/chat/gateway-providers/routing";
import { withChatSpanAttributes } from "@/chat/pi/chat-span";
import { GATEWAY_PROVIDER } from "@/chat/pi/gateway-models";

/** A pi-ai `streamSimple` function that one app owns. */
export type ModelStream = typeof streamSimple;

// pi-ai's `streamSimple` uses the provider's env key when a call passes none.
function withEnvApiKey(
  model: Model<Api>,
  options: Parameters<ModelStream>[2],
): Parameters<ModelStream>[2] {
  if (options?.apiKey?.trim()) return options;
  const apiKey = getEnvApiKey(model.provider, options?.env);
  return apiKey && apiKey !== "<authenticated>"
    ? { ...options, apiKey }
    : options;
}

function isMessagesModel(
  model: Model<Api>,
): model is Model<"anthropic-messages"> {
  return model.api === "anthropic-messages";
}

/**
 * Build the model stream of one app. Messages calls carry the `only` list of
 * the providers that the app enables, and call pi-ai's Messages stream
 * directly: pi-ai's own provider registration uses dynamic `import()`, which
 * rolldown breaks. Other APIs use pi-ai's `streamSimple`.
 */
export function modelStreamFor(
  app: Pick<AppContext, "state" | "gatewayProviderCopies">,
): ModelStream {
  const messages = withEnabledGatewayProviders(app, streamSimpleAnthropic);
  return (model, context, options) =>
    isMessagesModel(model)
      ? messages(
          model,
          normalizeContext(context),
          withEnvApiKey(model, options),
        )
      : streamSimple(model, context, options);
}

/**
 * `modelStreamFor` for callers that record no `gen_ai.chat` span of their
 * own. Messages calls go through an app-owned pi-ai `Models`, which the SDK's
 * `piAiIntegration` traces, and `withChatSpanAttributes` adds Junior's
 * attributes to that span.
 */
export function tracedModelStreamFor(
  app: Pick<AppContext, "state" | "gatewayProviderCopies">,
): ModelStream {
  const models = createModels();
  models.setProvider(
    createProvider({
      id: GATEWAY_PROVIDER,
      // A call that passes no key uses the env key.
      auth: {
        apiKey: envApiKeyAuth("Vercel AI Gateway API key", [
          "AI_GATEWAY_API_KEY",
        ]),
      },
      models: [],
      api: {
        // Junior calls only `streamSimple`.
        stream: streamAnthropic,
        streamSimple: withChatSpanAttributes(
          withEnabledGatewayProviders(app, streamSimpleAnthropic),
        ),
      },
    }),
  );
  return (model, context, options) =>
    isMessagesModel(model)
      ? models.streamSimple(model, context, options)
      : streamSimple(model, context, options);
}
