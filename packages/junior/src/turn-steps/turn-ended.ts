import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import { abandonPendingReplies } from "@/delivery/abandon-replies";
import type { QueueConsumer } from "@/queue/contract";
import { readTurnEndedWork } from "@/core/turn/ended";
import {
  DELIVERY_SEND_WINDOW_MS,
  deliverThread,
  type Delivery,
} from "@/delivery/deliver";
import {
  REPLIES_PENDING_RETRY_SECONDS,
  retryWhileRepliesPending,
} from "@/delivery/turn-replies";
import { writeTurnEnded } from "@/delivery/turn-end";
import { noticeAutomatedTurnLimit } from "@/turn-steps/automated-turn-limit-notice";
import { recordTurnMetrics } from "@/turn-steps/metrics";
import { endOpenSignIns } from "@/turn-steps/sign-in-ended";
import type { HostEngineContext } from "@/turn-records/scheduling";
import { inThreadLogContext } from "@/turn-records/turn-log-context";
import { runTurnHooks } from "@/chat/core-hooks/turn-hooks";
import { publishTurnSettled } from "./turn-settled";

const TURN_ENDED_MAX_ATTEMPTS =
  Math.ceil(DELIVERY_SEND_WINDOW_MS / (REPLIES_PENDING_RETRY_SECONDS * 1000)) +
  3;

export function turnEndedConsumer(
  engineCtx: HostEngineContext,
  delivery: Delivery,
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext,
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
            message.threadId,
            delivery,
            bot.name,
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
        await writeTurnEnded(
          engineCtx,
          message,
          bot.name,
          finalAttempt ? "fail" : "retry",
        );
        await endOpenSignIns(engineCtx, message);
        await runTurnHooks(app, (hooks) => hooks.ended?.(message));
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
