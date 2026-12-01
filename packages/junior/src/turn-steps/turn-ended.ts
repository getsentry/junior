// Runs what follows a core Turn's end on this deployment: the queue consumer
// of the messages that a Turn ended, with the Delivery that sends its replies.
import type { SlackAdapter } from "@chat-adapter/slack";
import type { QueueConsumer } from "@/chat/queue/provider";
import type { EngineContext } from "@/core/engine-context";
import { readTurnEndedMessages } from "@/core/turn/ended";
import { deliverTurn, type Delivery } from "@/delivery/deliver";
import { createSlackSender } from "@/delivery/slack";
import { compat__writeTurnEnded } from "@/delivery/compat__turn-ended";
import {
  recordFailureNotice,
  type FailureNoticeBot,
} from "@/turn-steps/failure-notice";
import { settleDispatchTurn } from "@/turn-steps/dispatch-end";
import { recordTurnMetrics } from "@/turn-steps/metrics";
import { recordRunAnswer } from "@/turn-steps/run-answer";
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
 * metrics first, so a slow send does not hold back the spend, then sends its
 * replies, a run's answer, and a failed Turn's notice, settles its dispatch,
 * and closes its open sign-ins. It mounts on `engineCtx.queue`. `bot` authors
 * the replies in main's events and names the models in the notice.
 */
export function turnEndedConsumer(
  engineCtx: EngineContext,
  delivery: Delivery,
  bot: FailureNoticeBot,
): QueueConsumer {
  return readTurnEndedMessages(engineCtx, async (message) => {
    await recordTurnMetrics(engineCtx, message);
    await recordRunAnswer(engineCtx, message);
    await recordFailureNotice(engineCtx, message, bot);
    await deliverTurn(engineCtx, message, delivery, bot.userName);
    // After the sends, so a reply that sent now is on the settled dispatch.
    await settleDispatchTurn(engineCtx, message);
    // Compat: main's end event comes after the replies it delivered.
    await compat__writeTurnEnded(engineCtx, message, bot.userName);
    await endOpenSignIns(engineCtx, message);
  });
}
