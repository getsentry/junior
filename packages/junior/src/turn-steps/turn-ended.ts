// Runs what follows a core Turn's end on this deployment: the queue consumer
// of the messages that a Turn ended, with the Delivery that sends its replies.
import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { QueueConsumer } from "@/chat/queue/provider";
import { readTurnEndedMessages } from "@/core/turn/ended";
import { deliverConversation, type Delivery } from "@/delivery/deliver";
import { createSlackSender } from "@/delivery/slack";
import { compat__writeTurnEnded } from "@/delivery/compat__turn-ended";
import { recordFailureNotice } from "@/turn-steps/failure-notice";
import { recordTurnMetrics } from "@/turn-steps/metrics";
import { recordRunAnswer } from "@/turn-steps/run-answer";
import { endOpenSignIns } from "@/turn-steps/sign-in-ended";
import type { HostEngineContext } from "./engine-context";

/**
 * Creates the Delivery of this deployment. It sends replies to Slack
 * Destinations. Other platforms have no sender yet, so their replies fail.
 */
export function createDeploymentDelivery(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  args: {
    getSlackAdapter: () => SlackAdapter;
  },
): Delivery {
  const sendToSlack = createSlackSender(app, args);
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
 * metrics, then sends its replies, a run's answer, and a failed Turn's notice,
 * so a slow send does not hold back the spend. Last, it closes the Turn's open
 * sign-ins. The host mounts it on `engineCtx.queue`. The app's bot
 * authors the replies in main's events and names the models in the notice.
 */
export function turnEndedConsumer(
  engineCtx: HostEngineContext,
  delivery: Delivery,
  app: Pick<AppContext, "config" | "plugins" | "sql">,
): QueueConsumer {
  const bot = app.config.bot;
  return readTurnEndedMessages(engineCtx, async (message) => {
    await recordTurnMetrics(engineCtx, message);
    await recordRunAnswer(app, engineCtx, message);
    await recordFailureNotice(app, engineCtx, message);
    await deliverConversation(
      app,
      engineCtx,
      message.conversationId,
      delivery,
      bot.userName,
    );
    // Compat: main's end event comes after the replies it delivered.
    await compat__writeTurnEnded(engineCtx, message, bot.userName);
    await endOpenSignIns(engineCtx, message);
  });
}
