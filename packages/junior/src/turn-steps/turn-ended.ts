// Runs what follows a core Turn's end on this deployment: the queue consumer
// of the messages that a Turn ended, with the Delivery that sends its replies.
import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import { loadPendingMessageCards } from "@/chat/conversations/pending-cards";
import type { QueueConsumer } from "@/chat/queue/provider";
import { readTurnEndedMessages } from "@/core/turn/ended";
import { deliverConversation, type Delivery } from "@/delivery/deliver";
import { createSlackSender } from "@/delivery/slack";
import { retryWhileRepliesPending } from "@/delivery/turn-replies";
import { compat__writeTurnEnded } from "@/delivery/compat__turn-ended";
import { recordAgentUpdate } from "@/turn-steps/agent-update";
import { recordFailureNotice } from "@/turn-steps/failure-notice";
import { noticeAutomatedTurnLimit } from "@/turn-steps/automated-turn-limit-notice";
import { recordTurnMetrics } from "@/turn-steps/metrics";
import { findRunAnswerTurn } from "@/turn-steps/run-answer";
import { endOpenSignIns } from "@/turn-steps/sign-in-ended";
import type { HostEngineContext } from "./engine-context";

/**
 * Creates the Delivery of this deployment. It sends replies to Slack
 * Destinations, with the cards of their Turn's tool results. Other platforms
 * have no sender yet, so their replies fail.
 */
export function createDeploymentDelivery(
  app: Parameters<typeof loadPendingMessageCards>[0] &
    Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  args: {
    getSlackAdapter: () => SlackAdapter;
  },
): Delivery {
  const sendToSlack = createSlackSender(app, args);
  return {
    send: async ({ replyEventSeq, ...reply }) => {
      const { destination } = reply;
      if (destination.platform === "slack") {
        return sendToSlack({
          ...reply,
          destination,
          // As main, a reply carries the cards of its Turn's tool results.
          ...(replyEventSeq === undefined
            ? undefined
            : {
                cards: await loadPendingMessageCards(
                  app,
                  reply.conversationId,
                  replyEventSeq,
                ),
              }),
        });
      }
      throw new Error(`No sender for ${destination.platform} Destinations`);
    },
  };
}

/**
 * The queue consumer of the messages that a Turn ended. It records the Turn's
 * metrics, sends its replies, its notices, and a child's update to its
 * parent, and closes its open sign-ins. Each step is safe to rerun, so the
 * limit notice can retry until the replies are sent. The app's bot authors
 * the replies.
 */
export function turnEndedConsumer(
  engineCtx: HostEngineContext,
  delivery: Delivery,
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
): QueueConsumer {
  const bot = app.config.bot;
  return retryWhileRepliesPending(
    readTurnEndedMessages(engineCtx, async (message) => {
      await recordTurnMetrics(engineCtx, message);
      await recordFailureNotice(app, engineCtx, message);
      await recordAgentUpdate(app, engineCtx, message);
      await deliverConversation(
        app,
        engineCtx,
        message.conversationId,
        delivery,
        bot.userName,
      );
      await noticeAutomatedTurnLimit(app, engineCtx, message.turnId);
      // Compat: main's end event comes after the replies it delivered. A run's
      // answer consumer writes it once it records the answer's rows.
      if (!(await findRunAnswerTurn(engineCtx, message.turnId))) {
        await compat__writeTurnEnded(engineCtx, message, bot.userName);
      }
      await endOpenSignIns(engineCtx, message);
    }),
  );
}
