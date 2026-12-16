import type { BotConfig } from "@/chat/config";
import { logWarn } from "@/chat/logging";
import {
  decideSubscribedSlackThreadReply,
  type SubscribedDecisionInput,
} from "@/chat/services/subscribed-decision";
import type { AppContext } from "@/app/context-types";

export interface SubscribedReplyPolicyDeps {
  bot: Pick<BotConfig, "decisionModelId" | "slackUserName">;
  completeDecision: Parameters<
    typeof decideSubscribedSlackThreadReply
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
    const decision = await decideSubscribedSlackThreadReply(app, {
      botUserName: deps.bot.slackUserName,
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
