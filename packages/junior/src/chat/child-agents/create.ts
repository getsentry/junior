import type { AppContext } from "@/app/context-types";
import { randomUUID } from "node:crypto";
import type { StateAdapter } from "chat";
import { eq } from "drizzle-orm";
import * as z from "zod";
import { addThreadNote } from "@/threads/notes";
import { getThreadStoppedAtMs } from "@/threads/stop-state";
import type { ThreadStore } from "@/threads/store";
import { loadTurnStart } from "@/threads/turn-lifecycle";
import type { CredentialContext } from "@/chat/credentials/context";
import { isStopCancelled } from "@/core/turn/cancel";
import type { Actor } from "@/chat/actor";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import type { InboundMessage } from "@/chat/task-execution/store";
import {
  ensureThreadWake,
  getThreadWorkState,
  hasThreadStop,
} from "@/chat/task-execution/store";
import { juniorAgentBindings, juniorThreads } from "@/db/schema";
import { getAgentBinding } from "./bindings";
import { commitForkHistory } from "./fork-history";
import { readChildThreadSender } from "./child-input";
import { listOpenChildAgents } from "./list";
import { recordSubagentStartedMarker, type SubagentStart } from "./markers";
import {
  agentConfigSchema,
  readAgentConfig,
  type AgentConfig,
} from "@/threads/agent-config";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import {
  ChildAgentLimitError,
  AgentNameInUseError,
  AgentStoppedError,
} from "./errors";
import { getChildAgentLockName, getSpawnedChildThreadId } from "./ids";
import {
  appendParentMessage,
  buildParentMessage,
  type ParentMessageDelivery,
} from "./parent-message";
import { spawnChildAgentInputSchema, type SpawnChildAgentInput } from "./types";

export const MAX_ACTIVE_CHILD_AGENTS = 8;

type SpawnInput = ReturnType<typeof spawnChildAgentInputSchema.parse>;

async function assertCanGiveChildWork(
  app: Pick<AppContext, "sql">,
  parentThreadId: string,
): Promise<void> {
  if (
    (await readAgentConfig(app, parentThreadId)) !== undefined &&
    (await getThreadStoppedAtMs(app, parentThreadId)) !== undefined
  ) {
    throw new AgentStoppedError();
  }
}

function assertChildAgentCapacity(
  active: readonly string[],
  childThreadId: string,
): void {
  if (
    active.includes(childThreadId) ||
    active.length < MAX_ACTIVE_CHILD_AGENTS
  ) {
    return;
  }
  throw new ChildAgentLimitError(MAX_ACTIVE_CHILD_AGENTS);
}

async function createChildAgentThread(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  input: SpawnInput,
  childThreadId: string,
  nowMs: number,
): Promise<void> {
  await assertCanGiveChildWork(app, input.parentConversationId);
  if (
    input.agentName &&
    (await getAgentBinding(app, {
      name: input.agentName,
      parentConversationId: input.parentConversationId,
    }))
  ) {
    throw new AgentNameInUseError(input.agentName);
  }
  assertChildAgentCapacity(
    await listOpenChildAgents(app, input.parentConversationId),
    childThreadId,
  );
  await app.stores.conversations.createChild({
    childConversationId: childThreadId,
    kind: input.kind,
    parentConversationId: input.parentConversationId,
    nowMs,
    source: "internal",
    ...(input.title ? { title: input.title } : undefined),
  });
  if (input.agentName) {
    await app.sql.db().insert(juniorAgentBindings).values({
      childConversationId: childThreadId,
      name: input.agentName,
      parentConversationId: input.parentConversationId,
    });
  }
}

export type ChildTurnInbox = {
  write(message: InboundMessage): Promise<void>;
  wake(message: InboundMessage): Promise<void>;
};

export type ChildAgentDelivery =
  | { queue: ThreadWorkQueue; turnInbox?: undefined }
  | { queue?: undefined; turnInbox: ChildTurnInbox };

type ChildAgentWorkOptions = ChildAgentDelivery & {
  conversationStore?: ThreadStore | undefined;
  state?: StateAdapter | undefined;
};

async function giveChildAgentWork<T>(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  work: Parameters<typeof buildParentMessage>[0] &
    Pick<SubagentStart, "agentName" | "reasoningLevel" | "title">,
  options: ChildAgentWorkOptions,
  prepare: () => Promise<{
    delivery: ParentMessageDelivery | "noted" | "replay";
    value: T;
  }>,
): Promise<T> {
  const message = buildParentMessage(work);
  const prepared = await app.sql.withLock(
    getChildAgentLockName(work.parentConversationId),
    async () => {
      const prepared = await prepare();
      if (prepared.delivery === "noted" || prepared.delivery === "replay") {
        return prepared;
      }
      await recordSubagentStartedMarker(app, {
        agentName: work.agentName,
        childConversationId: work.childConversationId,
        createdAtMs: work.nowMs,
        input: work.text,
        markerId: message.inboundMessageId,
        parentConversationId: work.parentConversationId,
        parentToolCallId: work.parentToolCallId,
        reasoningLevel: work.reasoningLevel,
        title: work.title,
      });
      if (options.turnInbox) {
        await options.turnInbox.write(message);
      } else {
        await appendParentMessage(app, message, prepared.delivery, options);
      }
      return prepared;
    },
  );
  if (prepared.delivery === "noted") {
    return prepared.value;
  }
  if (options.turnInbox) {
    await options.turnInbox.wake(message);
    return prepared.value;
  }
  await ensureThreadWake(app, {
    conversationId: work.childConversationId,
    conversationStore: options.conversationStore,
    ...(prepared.delivery === "new_child"
      ? {
          idempotencyKey: `${message.inboundMessageId}:${randomUUID()}`,
          ignoreEnqueueMarker: true,
        }
      : { idempotencyKey: message.inboundMessageId }),
    queue: options.queue,
    state: options.state ?? app.state,
  });
  return prepared.value;
}

function spawnAgentConfig(input: SpawnInput): AgentConfig {
  return agentConfigSchema.parse({
    ...(input.agentType ? { agentType: input.agentType } : undefined),
    ...(input.fork ? { fork: true } : undefined),
    ...(input.reasoningLevel
      ? { reasoningLevel: input.reasoningLevel }
      : undefined),
  });
}

async function isStoppedInTurn(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  threadId: string,
  turnId: string,
  state: StateAdapter,
): Promise<boolean> {
  const runId = (await getThreadWorkState({ conversationId: threadId, state }))
    ?.execution.runId;
  if (
    runId &&
    (await hasThreadStop({ conversationId: threadId, runId, state }))
  ) {
    return true;
  }
  if (
    z.uuid().safeParse(turnId).success &&
    (await isStopCancelled({ executor: app.sql }, turnId))
  ) {
    return true;
  }
  const stoppedAtMs = await getThreadStoppedAtMs(app, threadId);
  if (stoppedAtMs === undefined) {
    return false;
  }
  const start = await loadTurnStart(app, threadId, turnId);
  return start === undefined || stoppedAtMs >= start.startedAtMs;
}

async function assertSameSpawn(
  app: Pick<AppContext, "sql" | "stores">,
  input: SpawnInput,
  child: { conversationId: string; kind: string },
): Promise<void> {
  const [sender, config] = await Promise.all([
    readChildThreadSender(app, child.conversationId),
    readAgentConfig(app, child.conversationId),
  ]);
  const expected = spawnAgentConfig(input);
  if (
    child.kind !== input.kind ||
    sender?.agentName !== input.agentName ||
    config?.agentType !== expected.agentType ||
    config?.fork !== expected.fork ||
    config?.reasoningLevel !== expected.reasoningLevel
  ) {
    throw new Error(
      `Spawn idempotency key was reused with different input for ${child.conversationId}`,
    );
  }
}

export async function spawnChildAgent(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  rawInput: SpawnChildAgentInput & { parentTurnId: string },
  options: ChildAgentWorkOptions,
  nowMs = Date.now(),
): Promise<{ childConversationId: string }> {
  const { parentTurnId, ...spawnInput } = rawInput;
  const input = spawnChildAgentInputSchema.parse(spawnInput);
  const childThreadId = getSpawnedChildThreadId(
    input.parentConversationId,
    input.idempotencyKey,
  );
  await giveChildAgentWork(
    app,
    {
      ...input,
      childConversationId: childThreadId,
      nowMs,
      text: input.input,
    },
    options,
    async () => {
      const child = await app.stores.conversations.get({
        conversationId: childThreadId,
      });
      if (child) {
        await assertSameSpawn(app, input, child);
        return { delivery: "replay", value: undefined };
      }
      if (
        await isStoppedInTurn(
          app,
          input.parentConversationId,
          parentTurnId,
          options.state ?? app.state,
        )
      ) {
        throw new AgentStoppedError();
      }
      await createChildAgentThread(app, input, childThreadId, nowMs);
      await app.sql
        .db()
        .update(juniorThreads)
        .set({
          agentConfig: spawnAgentConfig(input),
          detailVersion: nextDetailVersion,
        })
        .where(eq(juniorThreads.conversationId, childThreadId));
      if (input.fork) {
        await commitForkHistory(app, {
          childConversationId: childThreadId,
          parentConversationId: input.parentConversationId,
          parentToolCallId: input.parentToolCallId,
        });
      }
      return { delivery: "new_child", value: undefined };
    },
  );
  return { childConversationId: childThreadId };
}

export async function messageChildAgent(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  input: {
    actor: Actor;
    actorIdentityId?: string | undefined;
    childConversationId: string;
    credentialContext?: CredentialContext | undefined;
    idempotencyKey: string;
    input: string;
    parentConversationId: string;
    parentToolCallId: string;
    parentTurnId: string;
  },
  options: ChildAgentWorkOptions,
  nowMs = Date.now(),
): Promise<{ delivery: "noted" | "queued" | "started" }> {
  const { parentTurnId, ...work } = input;
  const sender = await readChildThreadSender(app, input.childConversationId);
  const delivery = await giveChildAgentWork(
    app,
    {
      ...work,
      agentName: sender?.agentName,
      nowMs,
      text: input.input,
      title: sender?.title,
    },
    options,
    async () => {
      if (
        await isStoppedInTurn(
          app,
          input.parentConversationId,
          parentTurnId,
          options.state ?? app.state,
        )
      ) {
        await addThreadNote(app, {
          conversationId: input.childConversationId,
          createdAtMs: nowMs,
          key: `stopped-parent-message:${input.parentConversationId}:${input.idempotencyKey}`,
          text: `Your parent agent sent this message while it was stopped, so it started no work: ${input.input}`,
        });
        return { delivery: "noted", value: "noted" as const };
      }
      await assertCanGiveChildWork(app, input.parentConversationId);
      const active = await listOpenChildAgents(app, input.parentConversationId);
      assertChildAgentCapacity(active, input.childConversationId);
      const queued = active.includes(input.childConversationId);
      return {
        delivery: "message",
        value: queued ? ("queued" as const) : ("started" as const),
      };
    },
  );
  return { delivery };
}
