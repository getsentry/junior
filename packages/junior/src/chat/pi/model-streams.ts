import type { AppContext } from "@/app/context-types";
import { streamSimple as streamSimpleAnthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import {
  type Api,
  getEnvApiKey,
  type Model,
  streamSimple,
} from "@earendil-works/pi-ai/compat";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { withEnabledGatewayProviders } from "@/chat/gateway-providers/routing";
import { takesLaterToolChanges } from "@/chat/pi/agent-history";
import { getActiveSpan } from "@/chat/sentry";
import { isNativeToolChangesRejection } from "@/chat/services/provider-error";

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

type MessagesStream = typeof streamSimpleAnthropic;

// A rejected request ends with an error before any other event, so nothing
// reached the caller yet. The retry sends the current tools instead, which
// rewrites the prompt cache once.
function withToolChangesFallback(stream: MessagesStream): MessagesStream {
  return (model, context, options) => {
    if (!takesLaterToolChanges(model)) return stream(model, context, options);
    const span = getActiveSpan();
    const out = createAssistantMessageEventStream();
    void (async () => {
      let first = true;
      for await (const event of stream(model, context, options)) {
        if (
          first &&
          event.type === "error" &&
          isNativeToolChangesRejection(event.error.errorMessage ?? "")
        ) {
          span?.setAttribute("app.ai.tool_changes.fallback", true);
          const retry = stream(
            {
              ...model,
              compat: { ...model.compat, supportsMidConvoToolChanges: false },
            },
            context,
            options,
          );
          for await (const retried of retry) out.push(retried);
          break;
        }
        first = false;
        out.push(event);
      }
      out.end();
    })();
    return out;
  };
}

/**
 * Build the model stream of one app. Messages calls carry the `only` list of
 * the providers that the app enables, go again once without native tool
 * changes when a provider rejects them, and call pi-ai's Messages stream
 * directly: pi-ai's own provider registration uses dynamic `import()`, which
 * rolldown breaks. Other APIs use pi-ai's `streamSimple`.
 */
export function modelStreamFor(
  app: Pick<AppContext, "state" | "gatewayProviderCopies">,
): ModelStream {
  const messages = withToolChangesFallback(
    withEnabledGatewayProviders(app, streamSimpleAnthropic),
  );
  return (model, context, options) =>
    isMessagesModel(model)
      ? messages(
          model,
          normalizeContext(context),
          withEnvApiKey(model, options),
        )
      : streamSimple(model, context, options);
}
