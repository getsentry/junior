// The telemetry context and failure reports of a core Turn's steps, as main
// binds them for an agent run: the Conversation and its privacy, the
// platform, the people, and the bot. Core's spans and the step's logs and
// captures inherit it.
import type { BotConfig } from "@/chat/config";
import { actorLogContext } from "@/chat/credentials/context";
import { runWithConversationPrivacy } from "@/chat/conversation-privacy";
import {
  logException,
  setSpanAttributes,
  withLogContext,
} from "@/chat/logging";
import { PluginCredentialFailureError } from "@/chat/services/plugin-auth-orchestration";
import {
  getToolErrorAttributes,
  isExpectedToolFailure,
  toolErrorSpanAttributes,
} from "@/chat/tool-support/tool-error-handler";
import type { EngineContext } from "@/core/engine-context";
import type { AdvanceTurnOptions } from "@/core/turn/advance";
import { conversationPrivacy } from "./prompt";
import { findTurnRequester } from "./requester";

/** The step hooks that give core's telemetry main's context and reports. */
export function stepTelemetry(
  deps: Pick<EngineContext, "executor">,
  bot: Pick<BotConfig, "userName">,
): Required<Pick<AdvanceTurnOptions, "withStepContext" | "captureFailure">> {
  return {
    withStepContext: async (turn, run) => {
      // Telemetry must not change the step's outcome. A failed lookup fails
      // the step's own lookup too, which core retries and then fails.
      const [found, privacy] = await Promise.all([
        findTurnRequester(deps, turn).catch(() => undefined),
        conversationPrivacy(deps.executor, turn.conversationId).catch(
          () => "private" as const,
        ),
      ]);
      const kind = found?.requester.source.kind;
      return runWithConversationPrivacy(privacy, () =>
        withLogContext(
          {
            conversationId: turn.conversationId,
            platform:
              kind === "slack" || kind === "web" || kind === "local"
                ? kind
                : undefined,
            ...(found
              ? actorLogContext(
                  found.requester.payload.actor,
                  found.credentialContext,
                )
              : undefined),
            assistantUserName: bot.userName,
          },
          run,
        ),
      );
    },
    captureFailure: (error, eventName, attributes) => {
      if (eventName !== "agent.tool_call.failed") {
        return logException(error, eventName, attributes);
      }
      // As main's tool error handler: the active span is the call's
      // `execute_tool` span, and an expected failure is not reported.
      const errorAttributes = toolErrorSpanAttributes(error);
      setSpanAttributes(errorAttributes);
      if (
        isExpectedToolFailure(error) ||
        error instanceof PluginCredentialFailureError
      ) {
        return undefined;
      }
      return logException(error, eventName, {
        ...attributes,
        ...errorAttributes,
        ...getToolErrorAttributes(error),
      });
    },
  };
}
