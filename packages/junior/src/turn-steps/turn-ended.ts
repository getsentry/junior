import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import { abandonPendingReplies } from "@/delivery/abandon-replies";
import { loadPendingMessageCards } from "@/threads/pending-cards";
import type { QueueConsumer } from "@/queue/contract";
import { readTurnEndedWork } from "@/core/turn/ended";
import { findTurnInputs } from "@/core/turn/inbox";
import {
  DELIVERY_SEND_WINDOW_MS,
  deliverThread,
  type Delivery,
} from "@/delivery/deliver";
import { createSlackSender } from "@/delivery/slack";
import {
  REPLIES_PENDING_RETRY_SECONDS,
  retryWhileRepliesPending,
} from "@/delivery/turn-replies";
import { compat__writeTurnEnded } from "@/delivery/compat__turn-ended";
import { noticeAutomatedTurnLimit } from "@/turn-steps/automated-turn-limit-notice";
import { recordTurnMetrics } from "@/turn-steps/metrics";
import { recordRunBlock } from "@/turn-steps/run-answer";
import { endOpenSignIns } from "@/turn-steps/sign-in-ended";
import type { HostEngineContext } from "./engine-context";
import { turnInputPayloadSchema } from "./input-payload";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { compat__afterCoreTurnEnds } from "./compat__main-exclusion";
import { inThreadLogContext } from "./step-telemetry";
import { publishTurnSettled } from "./turn-settled";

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

async function turnReplyAttribution(
  app: Pick<AppContext, "sql">,
  turnId: string,
) {
  const [first] = await findTurnInputs({ executor: app.sql }, turnId);
  return first && turnInputPayloadSchema.parse(first.payload).replyAttribution;
}

const TURN_ENDED_MAX_ATTEMPTS =
  Math.ceil(DELIVERY_SEND_WINDOW_MS / (REPLIES_PENDING_RETRY_SECONDS * 1000)) +
  3;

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
  conversationWorkQueue: ThreadWorkQueue,
): QueueConsumer {
  const bot = app.config.bot;
  return retryWhileRepliesPending(
    readTurnEndedWork(
      engineCtx,
      inThreadLogContext(async (message, _metadata, { finalAttempt }) => {
        let failed: { error: unknown } | undefined;
        let noticed = false;
        try {
          await recordTurnMetrics(engineCtx, message);
          await deliverThread(
            app,
            engineCtx,
            message.conversationId,
            delivery,
            bot.name,
            conversationWorkQueue,
          );
          await noticeAutomatedTurnLimit(app, engineCtx, message.turnId);
          noticed = true;
        } catch (error) {
          if (!finalAttempt) {
            throw error;
          }
          failed = { error };
        }
        if (finalAttempt) {
          await abandonPendingReplies(engineCtx, message, bot.name);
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
        await compat__writeTurnEnded(
          engineCtx,
          message,
          bot.name,
          finalAttempt ? "fail" : "retry",
        );
        await recordRunBlock(app, engineCtx, message);
        await endOpenSignIns(engineCtx, message);
        await compat__afterCoreTurnEnds(app, conversationWorkQueue, message);
        if (failed) {
          throw failed.error;
        }
      }),
      {
        maxAttempts: TURN_ENDED_MAX_ATTEMPTS,
        beforeDone: (message) => publishTurnSettled(engineCtx, message),
      },
    ),
  );
}
