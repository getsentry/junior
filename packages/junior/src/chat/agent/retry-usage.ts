import type { PiMessage } from "@/core/model/pi-messages";
import { isAssistantMessage } from "@/chat/pi/transcript";
import {
  hasAgentTurnUsage,
  type AgentTurnUsage,
  extractGenAiUsageSummary,
} from "@/usage";

export function getDiscardedRetryUsage(
  messages: PiMessage[],
  retryMessages: PiMessage[],
): AgentTurnUsage | undefined {
  const keepsExactPrefix =
    retryMessages.length <= messages.length &&
    retryMessages.every((message, index) => message === messages[index]);
  if (!keepsExactPrefix) {
    throw new Error("Agent retry must retain an exact message prefix");
  }

  const usage = extractGenAiUsageSummary(
    ...messages.slice(retryMessages.length).filter(isAssistantMessage),
  );
  return hasAgentTurnUsage(usage) ? usage : undefined;
}
