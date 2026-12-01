import type { BotConfig } from "@/chat/config";
import { logWarn } from "@/chat/logging";
import {
  decideSubscribedThreadReply,
  type SubscribedDecisionInput,
} from "@/chat/services/subscribed-decision";
import type { AppContext } from "@/app/context-types";

export interface SubscribedReplyPolicyDeps {
  /** The bot name to classify mentions of, and the model that decides. */
  bot: Pick<BotConfig, "decisionModelId" | "userName">;
  completeDecision: Parameters<
    typeof decideSubscribedThreadReply
  >[1]["completeDecision"];
}

export interface SubscribedReplyDecision {
  costUsd?: number;
  reason: string;
  replyProbability?: number;
  shouldReply: boolean;
  shouldUnsubscribe?: boolean;
}

export type SubscribedReplyPolicy = (
  args: SubscribedDecisionInput,
) => Promise<SubscribedReplyDecision>;

export function createSubscribedReplyPolicy(
  app: Pick<AppContext, "config">,
  deps: SubscribedReplyPolicyDeps,
): SubscribedReplyPolicy {
  return async (args) => {
    const decision = await decideSubscribedThreadReply(app, {
      botUserName: deps.bot.userName,
      modelId: deps.bot.decisionModelId,
      input: args,
      completeDecision: deps.completeDecision,
      logClassifierFailure: (error) => {
        logWarn("subscribed_message.classifier.failed", {
          "exception.message":
            error instanceof Error ? error.message : String(error),
        });
      },
    });

    const reason = decision.reasonDetail
      ? `${decision.reason}:${decision.reasonDetail}`
      : decision.reason;
    return {
      ...(decision.costUsd !== undefined
        ? { costUsd: decision.costUsd }
        : undefined),
      ...(decision.replyProbability !== undefined
        ? { replyProbability: decision.replyProbability }
        : undefined),
      shouldReply: decision.shouldReply,
      shouldUnsubscribe: decision.shouldUnsubscribe,
      reason,
    };
  };
}
