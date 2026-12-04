import type { AppContext } from "@/app/context-types";
import { streamSimple as streamSimpleAnthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import {
  type Api,
  getEnvApiKey,
  type Model,
  streamSimple,
} from "@earendil-works/pi-ai/compat";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { withEnabledGatewayProviders } from "@/chat/gateway-providers/routing";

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
