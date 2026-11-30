// The telemetry context and failure reports of a core Turn's steps, as main
// binds them for an agent run: the Conversation, the platform, the people,
// and the bot. Core's spans and the step's logs and captures inherit it.
import type { BotConfig } from "@/chat/config";
import { actorLogContext } from "@/chat/credentials/context";
import { logException, withLogContext } from "@/chat/logging";
import type { EngineContext } from "@/core/engine-context";
import type { AdvanceTurnOptions } from "@/core/turn/advance";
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
      const found = await findTurnRequester(deps, turn).catch(() => undefined);
      const kind = found?.requester.source.kind;
      return withLogContext(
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
      );
    },
    captureFailure: (error, eventName, attributes) =>
      logException(error, eventName, attributes),
  };
}
