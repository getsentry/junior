// Runs what follows a core Turn's end on this deployment: the queue consumer
// of the messages that a Turn ended, with the Delivery that sends its replies.
import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { QueueConsumer } from "@/chat/queue/provider";
import type { EngineContext } from "@/core/engine-context";
import { readTurnEndedMessages } from "@/core/turn/ended";
import { deliverTurn, type Delivery } from "@/delivery/deliver";
import { createSlackSender } from "@/delivery/slack";
import { compat__writeTurnEnded } from "@/delivery/compat__turn-ended";
import { recordTurnMetrics } from "@/turn-steps/metrics";
import { endOpenSignIns } from "@/turn-steps/sign-in-ended";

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
 * metrics, then sends its replies, so a send that waits does not hold back
 * the spend. Last, it closes the sign-ins that the Turn left open. The host
 * mounts it on `engineCtx.queue`. `botName` authors the replies in main's
 * events.
 */
export function turnEndedConsumer(
  engineCtx: EngineContext,
  delivery: Delivery,
  botName: string,
): QueueConsumer {
  return readTurnEndedMessages(engineCtx, async (message) => {
    await recordTurnMetrics(engineCtx, message);
    await deliverTurn(engineCtx, message, delivery, botName);
    // Compat: main's end event comes after the replies it delivered.
    await compat__writeTurnEnded(engineCtx, message, botName);
    await endOpenSignIns(engineCtx, message);
  });
}
