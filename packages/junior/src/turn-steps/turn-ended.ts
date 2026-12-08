// Runs what follows a core Turn's end on this deployment: the queue consumer
// of the messages that a Turn ended, with the Delivery that sends its replies.
import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import { abandonPendingReplies } from "@/delivery/abandon-replies";
import { loadPendingMessageCards } from "@/conversations/pending-cards";
import type { QueueConsumer } from "@/queue/contract";
import { readTurnEndedWork } from "@/core/turn/ended";
import { findTurnInputs } from "@/core/turn/inbox";
import {
  DELIVERY_SEND_WINDOW_MS,
  deliverConversation,
  type Delivery,
} from "@/delivery/deliver";
import { createSlackSender } from "@/delivery/slack";
import {
  REPLIES_PENDING_RETRY_SECONDS,
  retryWhileRepliesPending,
} from "@/delivery/turn-replies";
import { compat__writeTurnEnded } from "@/delivery/compat__turn-ended";
import { recordFailureNotice } from "@/turn-steps/failure-notice";
import { noticeAutomatedTurnLimit } from "@/turn-steps/automated-turn-limit-notice";
import { recordTurnMetrics } from "@/turn-steps/metrics";
import { recordRunAnswer } from "@/turn-steps/run-answer";
import { endOpenSignIns } from "@/turn-steps/sign-in-ended";
import type { HostEngineContext } from "./engine-context";
import { turnInputPayloadSchema } from "./input-payload";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { compat__afterCoreTurnEnds } from "./compat__main-exclusion";
import { inConversationLogContext } from "./step-telemetry";
import { publishTurnSettled } from "./turn-settled";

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
    send: async ({ replyEventSeq, turnId, ...reply }) => {
      const { destination } = reply;
      if (destination.platform === "slack") {
        return sendToSlack({
          ...reply,
          destination,
          // As main, a reply carries the cards of its Turn's tool results,
          // and a dispatch Turn's reply its attribution.
          ...(replyEventSeq === undefined
            ? undefined
            : {
                cards: await loadPendingMessageCards(
                  app,
                  reply.conversationId,
                  replyEventSeq,
                ),
                replyAttribution: await turnReplyAttribution(app, turnId),
              }),
        });
      }
      throw new Error(`No sender for ${destination.platform} Destinations`);
    },
  };
}

// The reply attribution that the Turn's first input carries, as main's Turn
// reads it from its dispatch.
async function turnReplyAttribution(
  app: Pick<AppContext, "sql">,
  turnId: string,
) {
  const [first] = await findTurnInputs({ executor: app.sql }, turnId);
  return first && turnInputPayloadSchema.parse(first.payload).replyAttribution;
}

// Enough tries, while the replies are pending, to outlast Delivery's send
// window, plus the first try and a check that lands just before a send
// settles. The last try ends the Turn's replies as failed.
const TURN_ENDED_MAX_ATTEMPTS =
  Math.ceil(DELIVERY_SEND_WINDOW_MS / (REPLIES_PENDING_RETRY_SECONDS * 1000)) +
  3;

/**
 * The queue consumer of the messages that a Turn ended. It sends the Turn's
 * replies, an Automation run's answer, its notices, and a child's update to
 * its parent, then sends the Turn-settled message. Each step is safe to
 * rerun, so it retries until the replies are sent, and the Conversation's
 * next Turn waits for it. The app's bot authors the replies.
 */
export function turnEndedConsumer(
  engineCtx: HostEngineContext,
  delivery: Delivery,
  app: Pick<
    AppContext,
    | "config"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  conversationWorkQueue: ConversationWorkQueue,
): QueueConsumer {
  const bot = app.config.bot;
  return retryWhileRepliesPending(
    readTurnEndedWork(
      engineCtx,
      inConversationLogContext(async (message, _metadata, { finalAttempt }) => {
        let failed: { error: unknown } | undefined;
        let noticed = false;
        try {
          await recordTurnMetrics(engineCtx, message);
          await recordFailureNotice(app, engineCtx, message);
          await recordRunAnswer(app, engineCtx, message);
          await deliverConversation(
            app,
            engineCtx,
            message.conversationId,
            delivery,
            bot.userName,
            conversationWorkQueue,
          );
          await noticeAutomatedTurnLimit(app, engineCtx, message.turnId);
          noticed = true;
        } catch (error) {
          // The last try still writes main's end, so the next Turn's input
          // comes after it.
          if (!finalAttempt) {
            throw error;
          }
          failed = { error };
        }
        // The next Turn starts after this try, so no reply may go out later.
        if (finalAttempt) {
          await abandonPendingReplies(engineCtx, message, bot.userName);
          // The notice waits for the replies, which the abandon settled.
          if (!noticed) {
            await noticeAutomatedTurnLimit(
              app,
              engineCtx,
              message.turnId,
            ).catch((error: unknown) => {
              failed ??= { error };
            });
          }
        }
        // Compat: main's end event comes after the replies it delivered.
        await compat__writeTurnEnded(
          engineCtx,
          message,
          bot.userName,
          finalAttempt ? "fail" : "retry",
        );
        await endOpenSignIns(engineCtx, message);
        // Compat: main work that waited for this Turn runs after its replies.
        await compat__afterCoreTurnEnds(app, conversationWorkQueue, message);
        if (failed) {
          throw failed.error;
        }
      }),
      {
        maxAttempts: TURN_ENDED_MAX_ATTEMPTS,
        // The replies are settled and main's end is written, so the steps
        // that read them run now, also after a last try that failed.
        beforeDone: (message) => publishTurnSettled(engineCtx, message),
      },
    ),
  );
}
