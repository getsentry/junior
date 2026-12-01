// Runs what follows a core Turn's end on this deployment: the queue consumer
// of the messages that a Turn ended, with the Delivery that sends its replies.
import type { SlackAdapter } from "@chat-adapter/slack";
import type { QueueConsumer } from "@/chat/queue/provider";
import type { EngineContext } from "@/core/engine-context";
import { readTurnEndedMessages } from "@/core/turn/ended";
import { deliverConversation, type Delivery } from "@/delivery/deliver";
import { createSlackSender } from "@/delivery/slack";
import { compat__writeTurnEnded } from "@/delivery/compat__turn-ended";
import {
  recordFailureNotice,
  type FailureNoticeBot,
} from "@/turn-steps/failure-notice";
import { recordTurnMetrics } from "@/turn-steps/metrics";
import { findRunAnswerTurn } from "@/turn-steps/run-answer";
import { endOpenSignIns } from "@/turn-steps/sign-in-ended";

/**
 * Creates the Delivery of this deployment. It sends replies to Slack
 * Destinations. Other platforms have no sender yet, so their replies fail.
 */
export function createDeploymentDelivery(args: {
  getSlackAdapter: () => SlackAdapter;
}): Delivery {
  const sendToSlack = createSlackSender(args);
  return {
    send: async (reply) => {
      const { destination } = reply;
      if (destination.platform === "slack") {
        return sendToSlack({ ...reply, destination });
      }
      throw new Error(`No sender for ${destination.platform} Destinations`);
    },
  };
}

/**
 * The queue consumer of the messages that a Turn ended. It records the Turn's
 * metrics, then sends its replies and a failed Turn's notice, and closes its
 * open sign-ins. An Automation run's answer has its own consumer group. `bot`
 * authors the replies in main's events and names the models in the notice.
 */
export function turnEndedConsumer(
  engineCtx: EngineContext,
  delivery: Delivery,
  bot: FailureNoticeBot,
): QueueConsumer {
  return readTurnEndedMessages(engineCtx, async (message) => {
    await recordTurnMetrics(engineCtx, message);
    await recordFailureNotice(engineCtx, message, bot);
    await deliverConversation(
      engineCtx,
      message.conversationId,
      delivery,
      bot.userName,
    );
    // Compat: main's end event comes after the replies it delivered. A run's
    // answer consumer writes it once it records the answer's rows.
    if (!(await findRunAnswerTurn(engineCtx, message.turnId))) {
      await compat__writeTurnEnded(engineCtx, message, bot.userName);
    }
    await endOpenSignIns(engineCtx, message);
  });
}
