import type { AppContext } from "@/app/context-types";
import { streamSimple as streamSimpleAnthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import {
  type Api,
  type Model,
  streamSimple,
} from "@earendil-works/pi-ai/compat";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { withEnabledGatewayProviders } from "@/chat/gateway-providers/routing";
import { withKeptSystemPrompt } from "./kept-system-prompt";

/** A pi-ai `streamSimple` function that one app owns. */
export type ModelStream = typeof streamSimple;

function isMessagesModel(
  model: Model<Api>,
): model is Model<"anthropic-messages"> {
  return model.api === "anthropic-messages";
}

/**
 * Build the model stream of one app. Messages calls carry the `only` list of
 * the providers that the app enables, and call pi-ai's Messages stream
 * directly: pi-ai's own provider registration uses dynamic `import()`, which
 * rolldown breaks. Other APIs use pi-ai's `streamSimple`. Each request
 * sends its kept system prompt (`kept-system-prompt.ts`).
 */
export function modelStreamFor(
  app: Pick<AppContext, "state" | "gatewayProviderCopies">,
): ModelStream {
  const messages = withEnabledGatewayProviders(app, streamSimpleAnthropic);
  return withKeptSystemPrompt(app, (model, context, options) =>
    isMessagesModel(model)
      ? messages(model, normalizeContext(context), options)
      : streamSimple(model, context, options),
  );
}
