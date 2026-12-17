import type { AppContext } from "@/app/context-types";
import { createModels, createProvider } from "@earendil-works/pi-ai";
import {
  stream as streamAnthropic,
  streamSimple as streamSimpleAnthropic,
} from "@earendil-works/pi-ai/api/anthropic-messages";
import {
  type Api,
  type Model,
  streamSimple,
} from "@earendil-works/pi-ai/compat";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { withEnabledGatewayProviders } from "@/chat/gateway-providers/routing";
import { withChatSpanAttributes } from "@/chat/pi/chat-span";
import { GATEWAY_PROVIDER } from "@/chat/pi/gateway-models";
import { withKeptSystemPrompt } from "./kept-system-prompt";

export type ModelStream = typeof streamSimple;

function isMessagesModel(
  model: Model<Api>,
): model is Model<"anthropic-messages"> {
  return model.api === "anthropic-messages";
}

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

export function tracedModelStreamFor(
  app: Pick<AppContext, "state" | "gatewayProviderCopies">,
): ModelStream {
  const models = createModels();
  models.setProvider(
    createProvider({
      id: GATEWAY_PROVIDER,
      auth: {
        apiKey: {
          name: "Vercel AI Gateway API key",
          resolve: async ({ credential }) =>
            credential ? { auth: { apiKey: credential.key } } : undefined,
        },
      },
      models: [],
      api: {
        stream: streamAnthropic,
        streamSimple: withChatSpanAttributes(
          withEnabledGatewayProviders(app, streamSimpleAnthropic),
        ),
      },
    }),
  );
  return withKeptSystemPrompt(app, (model, context, options) =>
    isMessagesModel(model)
      ? models.streamSimple(model, context, options)
      : streamSimple(model, context, options),
  );
}
