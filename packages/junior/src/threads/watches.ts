import type { User } from "@sentry/junior-plugin-api";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import { listOwnedWatches } from "@/chat/events/owned-watches";
import { cancelWatch } from "@/chat/events/store";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { throwApiError } from "@/operations/http";
import { type ThreadWatchesReport } from "@/threads/schema/watch";
import { readThreadAccessFromSql } from "./access";

export async function requireThreadWatches(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  threadId: string,
  options: { viewer?: User | undefined } = {},
): Promise<ThreadWatchesReport> {
  const thread = await app.stores.threads.get({
    threadId,
  });
  if (!thread) throwApiError(404, "Thread not found.");

  const [accessByThread, owned] = await Promise.all([
    readThreadAccessFromSql(app.sql.db(), [threadId], options.viewer),
    listOwnedWatches(app, threadId),
  ]);
  const canExposePayload =
    accessByThread.get(threadId)?.canViewPrivateContent ?? false;

  const catalog = buildEventCatalog(app);
  const watches = owned.map(({ childAgent, watch }) => {
    const url = canExposePayload
      ? catalog[watch.namespace]?.resourceUrl?.({
          identifier: watch.identifier,
          resourceType: watch.resourceType,
        })
      : undefined;
    return {
      ...(childAgent
        ? {
            childAgent: {
              threadId: childAgent.threadId,
              ...(canExposePayload && childAgent.name
                ? { name: childAgent.name }
                : undefined),
            },
          }
        : undefined),
      createdAt: new Date(watch.createdAtMs).toISOString(),
      events: watch.events,
      expiresAt: new Date(watch.expiresAtMs).toISOString(),
      ...(watch.firesAtMs !== undefined
        ? { firesAt: new Date(watch.firesAtMs).toISOString() }
        : undefined),
      id: watch.id,
      namespace: watch.namespace,
      resourceType: watch.resourceType,
      ...(canExposePayload
        ? {
            intent: watch.intent,
            label: watch.label,
            ...(watch.match ? { match: watch.match } : undefined),
            ...(url ? { url } : undefined),
          }
        : { redacted: true as const }),
    };
  });

  return { threadId, watches };
}

export async function cancelThreadWatchForViewer(
  app: Pick<BaseContext, "config" | "sql" | "state">,
  viewer: User,
  threadId: string,
  watchId: string,
): Promise<void> {
  const access = (
    await readThreadAccessFromSql(app.sql.db(), [threadId], viewer)
  ).get(threadId);
  if (!access?.canViewPrivateContent) {
    throwApiError(404, "Thread not found.");
  }
  if (!access.isParticipant) {
    throwApiError(403, "Only conversation participants can cancel a Watch.");
  }
  const watch = await cancelWatch(app, {
    threadId,
    id: watchId,
  });
  if (!watch) throwApiError(404, "Watch not found.");
  if (watch.status === "completed") {
    throwApiError(409, "Watch already completed.");
  }
}
