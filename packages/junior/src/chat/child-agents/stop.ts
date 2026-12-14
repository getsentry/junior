import type { Actor } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { and, eq, gt, inArray, isNotNull, ne, or } from "drizzle-orm";
import type { StateAdapter } from "chat";
import { stopThreadTree } from "@/threads/session-stop";
import { getThreadStoppedAtMs } from "@/threads/stop-state";
import { readAgentConfig } from "@/threads/agent-config";
import { publishAgentUpdate } from "@/threads/watch-events";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { listActiveMailboxTurns } from "@/chat/task-execution/mailbox-turn";
import { readInboundMessageSender } from "@/chat/task-execution/message-sender";
import {
  dropPendingMessages,
  getThreadWorkState,
  hasThreadStop,
} from "@/chat/task-execution/store";
import { juniorThreads } from "@/db/schema";
import {
  dropWaitingAgentUpdates,
  findCutWorkActor,
} from "@/turn-steps/child-stops";
import { mapBounded } from "@/fan-out";
import { recordStoppedChildAgentEnded } from "./markers";
import { dropWaitingParentMessages } from "./parent-message";
import { readParentMessage } from "./parent-message-input";
import { parentResultActor } from "@/threads/kind-behavior";
import { isStopResult } from "./child-input";
import { getChildAgentLockName } from "./ids";

export async function stopChildAgent(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    childConversationId: string;
    parentConversationId: string;
    state?: StateAdapter;
    sentAtMs?: number;
  },
): Promise<{ stopped: boolean } | undefined> {
  const wasStopped =
    (await getThreadStoppedAtMs(app, args.childConversationId)) !== undefined;
  const conversationIds = await lockOwnedChildAgentTree(app, args);
  if (!conversationIds) {
    return undefined;
  }
  await finishStoppedTree(app, conversationIds, {
    sentAtOrBeforeMs: args.sentAtMs,
    stoppedAtMs: args.sentAtMs ?? Date.now(),
    state: args.state,
  });
  await dropUnreadLoopReplies(
    app,
    [args.parentConversationId, ...conversationIds],
    conversationIds,
    args.state ?? app.state,
  );
  return { stopped: !wasStopped };
}

export async function stopChildAgentsOf(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  conversationId: string,
  state?: StateAdapter,
): Promise<void> {
  const stoppedAtMs = await getThreadStoppedAtMs(app, conversationId);
  if (stoppedAtMs === undefined) {
    return;
  }
  const nowMs = Date.now();
  const conversationIds = await lockChildAgentTree(app, conversationId, {
    createdAfterMs: stoppedAtMs,
  });
  const stoppedIds = conversationIds.filter((id) => id !== conversationId);
  await finishStoppedTree(app, stoppedIds, {
    nowMs,
    stoppedAtMs,
    state,
  });
  await dropUnreadLoopReplies(
    app,
    conversationIds,
    stoppedIds,
    state ?? app.state,
  );
  await dropOwnUnreadLoopReplies(app, conversationId, state);
}

export async function stopChildAgentsBelow(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  conversationId: string,
  options: {
    nowMs: number;
    queue?: ThreadWorkQueue | undefined;
    sentAtOrBeforeMs?: number | undefined;
    stoppedAtMs: number;
    state?: StateAdapter | undefined;
  },
): Promise<void> {
  const { nowMs, queue, sentAtOrBeforeMs, stoppedAtMs, state } = options;
  const conversationIds = await lockChildAgentTree(app, conversationId);
  const stoppedIds = conversationIds.filter((id) => id !== conversationId);
  await finishStoppedTree(app, stoppedIds, {
    nowMs,
    queue,
    sentAtOrBeforeMs,
    stoppedAtMs,
    state,
  });
  await dropUnreadLoopReplies(
    app,
    conversationIds,
    stoppedIds,
    state ?? app.state,
  );
}

async function dropUnreadLoopReplies(
  app: Pick<AppContext, "config" | "sql" | "stores">,
  mailboxIds: readonly string[],
  stoppedIds: readonly string[],
  state: StateAdapter,
): Promise<void> {
  if (stoppedIds.length === 0) return;
  const stopped = new Set(stoppedIds);
  await mapBounded(mailboxIds, async (conversationId) => {
    await dropWaitingAgentUpdates(app, conversationId, stoppedIds);
    const messages =
      (await getThreadWorkState({ conversationId, state }))?.messages ?? [];
    const inboundMessageIds = messages.flatMap((message) => {
      const sender = readInboundMessageSender(message);
      return sender &&
        !isStopResult(message) &&
        stopped.has(sender.conversationId)
        ? [message.inboundMessageId]
        : [];
    });
    if (inboundMessageIds.length > 0) {
      await dropPendingMessages(app, {
        conversationId,
        inboundMessageIds,
        state,
      });
    }
  });
}

export async function dropOwnUnreadLoopReplies(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  conversationId: string,
  state?: StateAdapter,
): Promise<void> {
  const parents = await app.sql
    .db()
    .select({ id: juniorThreads.parentConversationId })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, conversationId));
  await dropUnreadLoopReplies(
    app,
    parents.flatMap((parent) => (parent.id ? [parent.id] : [])),
    [conversationId],
    state ?? app.state,
  );
}

async function finishStoppedTree(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  conversationIdsToStop: string[],
  options: Omit<Parameters<typeof stopThreadTree>[2], "onStopSaved">,
): Promise<void> {
  await mapBounded(conversationIdsToStop, (conversationId) =>
    cancelWaitingParentMessages(app, conversationId, {
      nowMs: options.stoppedAtMs,
      state: options.state,
    }),
  );
  await stopThreadTree(app, conversationIdsToStop, options);
}

export async function cancelWaitingParentMessages(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  conversationId: string,
  options: { nowMs?: number | undefined; state?: StateAdapter | undefined },
): Promise<void> {
  await recordStoppedChildAgentEnded(app, conversationId, options);
  await dropWaitingParentMessages(
    app,
    conversationId,
    options.state ?? app.state,
  );
}

export async function reportPersonStopToParent(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  conversationId: string,
  options: {
    queue: ThreadWorkQueue;
    state: StateAdapter;
    stoppedAtMs: number;
  },
): Promise<void> {
  if (!(await readAgentConfig(app, conversationId))) {
    return;
  }
  const conversation = await app.stores.conversations.get({ conversationId });
  if (!conversation) {
    return;
  }
  const starter =
    (await findMailboxCutWorkActor(app, conversationId, options.state)) ??
    (await findCutWorkActor(app, conversationId));
  if (!starter) {
    return;
  }
  await publishAgentUpdate(
    app,
    conversationId,
    { type: "stopped", stoppedAtMs: options.stoppedAtMs },
    {
      queue: options.queue,
      starter,
      state: options.state,
      update: async () => ({
        status: "stopped",
        text: `A person stopped this ${conversation.kind}.`,
      }),
    },
  );
}

async function findMailboxCutWorkActor(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  conversationId: string,
  state: StateAdapter,
): Promise<Actor | undefined> {
  const work = await getThreadWorkState({ conversationId, state });
  const runId = work?.execution.runId;
  if (runId && (await hasThreadStop({ conversationId, runId, state }))) {
    return undefined;
  }
  const [firstWaiting] = (work?.messages ?? []).flatMap((message) => {
    const parentMessage = readParentMessage(message);
    return parentMessage ? [parentMessage] : [];
  });
  const [turn] = runId ? await listActiveMailboxTurns(app, conversationId) : [];
  if (!runId && !work?.messages.length) {
    return undefined;
  }
  return turn?.actor
    ? parentResultActor(turn.actor, turn.source?.kind)
    : (firstWaiting?.actor ?? EVENT_SYSTEM_ACTOR);
}

async function lockAgentThreadTree(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<string[]> {
  const executor = app.sql;
  const conversationIds = [conversationId];
  let parents = conversationIds;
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
      .select({ childConversationId: juniorThreads.conversationId })
      .from(juniorThreads)
      .where(
        and(
          inArray(juniorThreads.parentConversationId, parents),
          isNotNull(juniorThreads.agentConfig),
        ),
      );
    parents = rows
      .map((row) => row.childConversationId)
      .filter((id) => !conversationIds.includes(id));
    conversationIds.push(...parents);
  }
  /* oxlint-enable no-await-in-loop */
  return conversationIds;
}

async function withChildAgentsCreatedAfter(
  app: Pick<AppContext, "sql">,
  conversationId: string,
  conversationIds: readonly string[],
  createdAfterMs: number,
): Promise<string[]> {
  const links = await app.sql
    .db()
    .select({
      childConversationId: juniorThreads.conversationId,
      parentConversationId: juniorThreads.parentConversationId,
    })
    .from(juniorThreads)
    .where(
      and(
        inArray(juniorThreads.parentConversationId, [...conversationIds]),
        isNotNull(juniorThreads.agentConfig),
        or(
          ne(juniorThreads.parentConversationId, conversationId),
          gt(juniorThreads.createdAt, new Date(createdAfterMs)),
        ),
      ),
    );
  const kept = [conversationId];
  for (let index = 0; index < kept.length; index += 1) {
    for (const link of links) {
      if (
        link.parentConversationId === kept[index] &&
        !kept.includes(link.childConversationId)
      ) {
        kept.push(link.childConversationId);
      }
    }
  }
  return kept;
}

async function lockOwnedChildAgentTree(
  app: Pick<AppContext, "sql">,
  args: {
    childConversationId: string;
    parentConversationId: string;
  },
): Promise<string[] | undefined> {
  const [child] = await app.sql
    .db()
    .select({ conversationId: juniorThreads.conversationId })
    .from(juniorThreads)
    .where(
      and(
        eq(juniorThreads.conversationId, args.childConversationId),
        eq(juniorThreads.parentConversationId, args.parentConversationId),
        isNotNull(juniorThreads.agentConfig),
      ),
    );
  return child
    ? await lockChildAgentTree(app, args.childConversationId)
    : undefined;
}

async function lockChildAgentTree(
  app: Pick<AppContext, "sql">,
  conversationId: string,
  options: { createdAfterMs?: number } = {},
): Promise<string[]> {
  return await app.sql.withLock(
    getChildAgentLockName(conversationId),
    async () => {
      const lockedIds = await lockAgentThreadTree(app, conversationId);
      return options.createdAfterMs === undefined
        ? lockedIds
        : await withChildAgentsCreatedAfter(
            app,
            conversationId,
            lockedIds,
            options.createdAfterMs,
          );
    },
  );
}
