import type { BaseContext } from "@/base-context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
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
import { withEnabledGatewayProviders } from "@/chat/gateway-providers/routing";
import { withChatSpanAttributes } from "@/chat/pi/chat-span";
import { GATEWAY_PROVIDER } from "@/chat/pi/gateway-models";
import { withKeptSystemPrompt } from "./kept-system-prompt";
import { withSharedSystemCache } from "./system-cache-blocks";

export type ModelStream = typeof streamSimple;

function isMessagesModel(
  model: Model<Api>,
): model is Model<"anthropic-messages"> {
  return model.api === "anthropic-messages";
}

export function tracedModelStreamFor(
  app: Pick<BaseContext, "state"> & GatewayProvidersContext,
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
        streamSimple: withSharedSystemCache(
          withChatSpanAttributes(
            withEnabledGatewayProviders(app, streamSimpleAnthropic),
          ),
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
