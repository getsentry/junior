import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { AttachmentsContext } from "@/chat/attachments/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import { and, eq, gt, inArray, isNotNull, ne, or } from "drizzle-orm";
import type { StateAdapter } from "chat";
import { stopThreadTree } from "@/threads/actions/session-stop";
import { getThreadStoppedAtMs } from "@/threads/stop-state";
import { readAgentConfig } from "@/threads/sql/agent-config";
import { publishAgentUpdate } from "@/chat/child-agents/publish-agent-update";
import { juniorThreads } from "@/db/schema";
import {
  dropWaitingAgentUpdates,
  findCutWorkActor,
} from "@/turn-inputs/child-stops";
import { mapBounded } from "@/fan-out";
import { recordStoppedChildAgentEnded } from "@/chat/child-agents/markers";
import { getChildAgentLockName } from "@/chat/child-agents/ids";

export async function stopChildAgent(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    ThreadsContext &
    Pick<PluginsContext, "catalog" | "plugins"> &
    Pick<AttachmentsContext, "attachmentStorage"> &
    GatewayProvidersContext &
    CoreHooksContext,
  args: {
    childThreadId: string;
    parentThreadId: string;
    state?: StateAdapter;
    sentAtMs?: number;
  },
): Promise<{ stopped: boolean } | undefined> {
  const wasStopped =
    (await getThreadStoppedAtMs(app, args.childThreadId)) !== undefined;
  const threadIds = await lockOwnedChildAgentTree(app, args);
  if (!threadIds) {
    return undefined;
  }
  await finishStoppedTree(app, threadIds, {
    sentAtOrBeforeMs: args.sentAtMs,
    stoppedAtMs: args.sentAtMs ?? Date.now(),
    state: args.state,
  });
  await dropUnreadLoopReplies(
    app,
    [args.parentThreadId, ...threadIds],
    threadIds,
  );
  return { stopped: !wasStopped };
}

export async function stopChildAgentsOf(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    ThreadsContext &
    Pick<PluginsContext, "catalog" | "plugins"> &
    Pick<AttachmentsContext, "attachmentStorage"> &
    GatewayProvidersContext &
    CoreHooksContext,
  threadId: string,
  state?: StateAdapter,
): Promise<void> {
  const stoppedAtMs = await getThreadStoppedAtMs(app, threadId);
  if (stoppedAtMs === undefined) {
    return;
  }
  const nowMs = Date.now();
  const threadIds = await lockChildAgentTree(app, threadId, {
    createdAfterMs: stoppedAtMs,
  });
  const stoppedIds = threadIds.filter((id) => id !== threadId);
  await finishStoppedTree(app, stoppedIds, {
    nowMs,
    stoppedAtMs,
    state,
  });
  await dropUnreadLoopReplies(app, threadIds, stoppedIds);
  await dropOwnUnreadLoopReplies(app, threadId);
}

export async function stopChildAgentsBelow(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    ThreadsContext &
    Pick<PluginsContext, "catalog" | "plugins"> &
    Pick<AttachmentsContext, "attachmentStorage"> &
    GatewayProvidersContext &
    CoreHooksContext,
  threadId: string,
  options: {
    nowMs: number;
    sentAtOrBeforeMs?: number | undefined;
    stoppedAtMs: number;
    state?: StateAdapter | undefined;
  },
): Promise<void> {
  const { nowMs, sentAtOrBeforeMs, stoppedAtMs, state } = options;
  const threadIds = await lockChildAgentTree(app, threadId);
  const stoppedIds = threadIds.filter((id) => id !== threadId);
  await finishStoppedTree(app, stoppedIds, {
    nowMs,
    sentAtOrBeforeMs,
    stoppedAtMs,
    state,
  });
  await dropUnreadLoopReplies(app, threadIds, stoppedIds);
}

async function dropUnreadLoopReplies(
  app: Pick<BaseContext, "config" | "sql"> & Pick<ThreadsContext, "stores">,
  mailboxIds: readonly string[],
  stoppedIds: readonly string[],
): Promise<void> {
  if (stoppedIds.length === 0) return;
  await mapBounded(mailboxIds, async (threadId) => {
    await dropWaitingAgentUpdates(app, threadId, stoppedIds);
  });
}

export async function dropOwnUnreadLoopReplies(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  threadId: string,
): Promise<void> {
  const parents = await app.sql
    .db()
    .select({ id: juniorThreads.parentThreadId })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
  await dropUnreadLoopReplies(
    app,
    parents.flatMap((parent) => (parent.id ? [parent.id] : [])),
    [threadId],
  );
}

async function finishStoppedTree(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    ThreadsContext &
    Pick<PluginsContext, "catalog" | "plugins"> &
    Pick<AttachmentsContext, "attachmentStorage"> &
    GatewayProvidersContext &
    CoreHooksContext,
  threadIdsToStop: string[],
  options: Omit<Parameters<typeof stopThreadTree>[2], "onStopSaved">,
): Promise<void> {
  await mapBounded(threadIdsToStop, (threadId) =>
    cancelWaitingParentMessages(app, threadId, {
      nowMs: options.stoppedAtMs,
      state: options.state,
    }),
  );
  await stopThreadTree(app, threadIdsToStop, options);
}

export async function cancelWaitingParentMessages(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  threadId: string,
  options: { nowMs?: number | undefined; state?: StateAdapter | undefined },
): Promise<void> {
  await recordStoppedChildAgentEnded(app, threadId, options);
}

export async function reportPersonStopToParent(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  threadId: string,
  options: { stoppedAtMs: number },
): Promise<void> {
  if (!(await readAgentConfig(app, threadId))) {
    return;
  }
  const thread = await app.stores.threads.get({
    threadId,
  });
  if (!thread) {
    return;
  }
  const starter = await findCutWorkActor(app, threadId);
  if (!starter) {
    return;
  }
  await publishAgentUpdate(
    app,
    threadId,
    { type: "stopped", stoppedAtMs: options.stoppedAtMs },
    {
      starter,
      update: async () => ({
        status: "stopped",
        text: `A person stopped this ${thread.kind}.`,
      }),
    },
  );
}

async function lockAgentThreadTree(
  app: Pick<BaseContext, "sql">,
  threadId: string,
): Promise<string[]> {
  const executor = app.sql;
  const threadIds = [threadId];
  let parents = threadIds;
  /* oxlint-disable no-await-in-loop -- Each level reads the children of the level before, after it holds their parents' locks. */
  while (parents.length > 0) {
    for (const parent of parents) {
      await executor.withLock(
        getChildAgentLockName(parent),
        async () => undefined,
      );
    }
    const rows = await executor
      .db()
      .select({ childThreadId: juniorThreads.threadId })
      .from(juniorThreads)
      .where(
        and(
          inArray(juniorThreads.parentThreadId, parents),
          isNotNull(juniorThreads.agentConfig),
        ),
      );
    parents = rows
      .map((row) => row.childThreadId)
      .filter((id) => !threadIds.includes(id));
    threadIds.push(...parents);
  }
  /* oxlint-enable no-await-in-loop */
  return threadIds;
}

async function withChildAgentsCreatedAfter(
  app: Pick<BaseContext, "sql">,
  threadId: string,
  threadIds: readonly string[],
  createdAfterMs: number,
): Promise<string[]> {
  const links = await app.sql
    .db()
    .select({
      childThreadId: juniorThreads.threadId,
      parentThreadId: juniorThreads.parentThreadId,
    })
    .from(juniorThreads)
    .where(
      and(
        inArray(juniorThreads.parentThreadId, [...threadIds]),
        isNotNull(juniorThreads.agentConfig),
        or(
          ne(juniorThreads.parentThreadId, threadId),
          gt(juniorThreads.createdAt, new Date(createdAfterMs)),
        ),
      ),
    );
  const kept = [threadId];
  for (let index = 0; index < kept.length; index += 1) {
    for (const link of links) {
      if (
        link.parentThreadId === kept[index] &&
        !kept.includes(link.childThreadId)
      ) {
        kept.push(link.childThreadId);
      }
    }
  }
  return kept;
}

async function lockOwnedChildAgentTree(
  app: Pick<BaseContext, "sql">,
  args: {
    childThreadId: string;
    parentThreadId: string;
  },
): Promise<string[] | undefined> {
  const [child] = await app.sql
    .db()
    .select({ threadId: juniorThreads.threadId })
    .from(juniorThreads)
    .where(
      and(
        eq(juniorThreads.threadId, args.childThreadId),
        eq(juniorThreads.parentThreadId, args.parentThreadId),
        isNotNull(juniorThreads.agentConfig),
      ),
    );
  return child ? await lockChildAgentTree(app, args.childThreadId) : undefined;
}

async function lockChildAgentTree(
  app: Pick<BaseContext, "sql">,
  threadId: string,
  options: { createdAfterMs?: number } = {},
): Promise<string[]> {
  return await app.sql.withLock(getChildAgentLockName(threadId), async () => {
    const lockedIds = await lockAgentThreadTree(app, threadId);
    return options.createdAfterMs === undefined
      ? lockedIds
      : await withChildAgentsCreatedAfter(
          app,
          threadId,
          lockedIds,
          options.createdAfterMs,
        );
  });
}
