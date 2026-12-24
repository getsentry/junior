import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import { backfillCacheWarmingGaps } from "@/chat/cache-warming/backfill";
import { createThreadEmbedder } from "@/threads/embedding";
import { runThreadEmbeddingBackfill } from "@/threads/embedding-backfill";
import { runLegacyUnlinkedOAuthTokenExpiry } from "@/chat/identities/legacy-unlinked-oauth-tokens";
import { runTimerWatchHeartbeat } from "@/chat/events/delivery/timers";
import { getRegistrations } from "@/chat/plugins/registrations";
import {
  createPluginEventPublisher,
  type AppEventPublisher,
} from "@/chat/plugin-hooks/routes";
import type { SendPluginTask } from "@/chat/plugins/task-queue";
import { mapBounded } from "@/fan-out";
import { logException, logInfo, logWarn } from "@/chat/logging";
import { settleStaleWorkingThreads } from "@/threads/sql/stored-status";
import { createHeartbeatContext } from "./context";
import type { IdentityDispatcher } from "@/chat/plugin-hooks/routes";
import {
  confirmDispatchMailboxAppend,
  getDispatchRecord,
  isTerminalDispatchStatus,
  listPendingDispatchMailboxAppends,
  markDispatchSettled,
} from "@/chat/dispatches/store";
import { AGENT_DISPATCH_MAX_AGE_MS, enqueueAgentDispatch } from "./work";

const DEFAULT_PLUGIN_LIMIT = 25;
const PLUGIN_HEARTBEAT_TIMEOUT_MS = 25_000;
const DISPATCH_MAILBOX_APPEND_LIMIT = 100;
async function runWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(`Plugin heartbeat exceeded ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

async function runPluginHeartbeats(args: {
  app: EngineAppContext;
  dispatchForIdentity: IdentityDispatcher;
  events: AppEventPublisher;
  limit?: number;
  nowMs: number;
  sendPluginTask: SendPluginTask;
}): Promise<void> {
  let count = 0;
  /* oxlint-disable no-await-in-loop -- Plugin dispatches take the shared pending-append index lock, which does not wait. */
  for (const plugin of getRegistrations(args.app)) {
    const pluginName = plugin.manifest.name;
    if (count >= (args.limit ?? DEFAULT_PLUGIN_LIMIT)) {
      break;
    }
    const heartbeat = plugin.hooks?.heartbeat;
    if (!heartbeat) {
      continue;
    }
    count += 1;
    try {
      const result = await runWithTimeout(
        Promise.resolve(
          heartbeat(
            createHeartbeatContext({
              app: args.app,
              dispatchForIdentity: args.dispatchForIdentity,
              events: createPluginEventPublisher(plugin, args.events),
              plugin,
              nowMs: args.nowMs,
              sendPluginTask: args.sendPluginTask,
            }),
          ),
        ),
        PLUGIN_HEARTBEAT_TIMEOUT_MS,
      );
      if (
        typeof result?.dispatchCount === "number" &&
        result.dispatchCount > 0
      ) {
        logInfo("plugin.heartbeat.dispatched", {
          "app.dispatch.count": result.dispatchCount,
          "app.plugin.name": pluginName,
        });
      }
    } catch (error) {
      logException(error, "plugin.heartbeat.failed", {
        "app.plugin.name": pluginName,
      });
    }
  }
  /* oxlint-enable no-await-in-loop */
}

export async function recoverPendingDispatchMailboxAppends(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext,
  args: {
    nowMs: number;
  },
): Promise<void> {
  const ids = (await listPendingDispatchMailboxAppends(app)).slice(
    0,
    DISPATCH_MAILBOX_APPEND_LIMIT,
  );
  /* oxlint-disable no-await-in-loop -- Each confirm takes the shared pending-append index lock, which does not wait. */
  for (const id of ids) {
    try {
      const dispatch = await getDispatchRecord(app, id);
      if (!dispatch || isTerminalDispatchStatus(dispatch.status)) {
        await confirmDispatchMailboxAppend(app, id);
        continue;
      }
      if (args.nowMs - dispatch.createdAtMs > AGENT_DISPATCH_MAX_AGE_MS) {
        const expired = await markDispatchSettled(app, id, {
          errorMessage:
            "Dispatch expired before its conversation mailbox append completed",
          status: "failed",
        });
        if (expired) {
          await mapBounded(app.coreRegistrations, async ({ coreHooks }) => {
            await coreHooks?.dispatchExpired?.(expired);
          });
        }
        await confirmDispatchMailboxAppend(app, id);
        continue;
      }
      await enqueueAgentDispatch(app, dispatch, {
        nowMs: args.nowMs,
      });
    } catch (error) {
      logException(error, "dispatch.mailbox.append_recovery.failed", {
        "app.dispatch.id": id,
      });
    }
  }
  /* oxlint-enable no-await-in-loop */
}

export async function runHeartbeat(args: {
  app: EngineAppContext;
  dispatchForIdentity: IdentityDispatcher;
  events: AppEventPublisher;
  nowMs: number;
  sendPluginTask: SendPluginTask;
}): Promise<void> {
  try {
    const settled = await settleStaleWorkingThreads(args.app.sql.db(), 100);
    if (settled > 0) {
      logWarn("conversation.status.stale_working.settled", {
        "app.conversation.count": settled,
      });
    }
  } catch (error) {
    logException(error, "conversation.status.stale_working.failed");
  }
  await recoverPendingDispatchMailboxAppends(args.app, {
    nowMs: args.nowMs,
  });
  /* oxlint-disable no-await-in-loop -- A later feature reads what an earlier one wrote, such as new alerts. */
  for (const registration of args.app.coreRegistrations) {
    await registration.coreHooks?.heartbeat?.(args.nowMs);
  }
  /* oxlint-enable no-await-in-loop */
  try {
    await runTimerWatchHeartbeat(args.app, { nowMs: args.nowMs });
  } catch (error) {
    logException(error, "watches.timer.heartbeat.failed");
  }
  await runPluginHeartbeats({
    app: args.app,
    dispatchForIdentity: args.dispatchForIdentity,
    events: args.events,
    nowMs: args.nowMs,
    sendPluginTask: args.sendPluginTask,
  });
  try {
    await backfillCacheWarmingGaps(args.app, { nowMs: args.nowMs });
  } catch (error) {
    logException(error, "cache_warming.backfill.failed");
  }
  try {
    await runThreadEmbeddingBackfill(
      args.app,
      createThreadEmbedder(args.app, {
        cost: { owner: "none" },
        modelId: args.app.config.bot.embeddingModelId,
        operation: "conversation_embedding",
      }),
    );
  } catch (error) {
    logException(error, "conversation_embeddings.backfill.failed");
  }
  try {
    await runLegacyUnlinkedOAuthTokenExpiry(args.app);
  } catch (error) {
    logException(error, "identities.legacy_unlinked_oauth_tokens.failed");
  }
}
