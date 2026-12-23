import type { PluginsContext } from "@/chat/plugins/context";
import type { ThreadsContext } from "@/threads/context";
import type { BaseContext } from "@/base-context";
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
import type { InboundMessage } from "@/turn-steps/inbound-message";
import { juniorAgentBindings, juniorThreads } from "@/db/schema";
import { getAgentBinding } from "./bindings";
import { commitForkHistory } from "./fork-history";
import { readChildThreadSender } from "@/threads/sql/child-agents";
import { listOpenChildAgents } from "@/threads/sql/child-agents";
import { recordSubagentStartedMarker, type SubagentStart } from "./markers";
import { agentConfigSchema, type AgentConfig } from "@/threads/agent-config";
import { readAgentConfig } from "@/threads/sql/agent-config";
import { nextDetailVersion } from "@/db/thread-detail-version";
import {
  ChildAgentLimitError,
  AgentNameInUseError,
  AgentStoppedError,
} from "./errors";
import { getChildAgentLockName, getSpawnedChildThreadId } from "./ids";
import {
  buildParentMessage,
  type ParentMessageDelivery,
} from "./parent-message";
import { spawnChildAgentInputSchema, type SpawnChildAgentInput } from "./types";

export const MAX_ACTIVE_CHILD_AGENTS = 8;

type SpawnInput = ReturnType<typeof spawnChildAgentInputSchema.parse>;

async function assertCanGiveChildWork(
  app: Pick<BaseContext, "sql">,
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
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  input: SpawnInput,
  childThreadId: string,
  nowMs: number,
): Promise<void> {
  await assertCanGiveChildWork(app, input.parentThreadId);
  if (
    input.agentName &&
    (await getAgentBinding(app, {
      name: input.agentName,
      parentThreadId: input.parentThreadId,
    }))
  ) {
    throw new AgentNameInUseError(input.agentName);
  }
  assertChildAgentCapacity(
    await listOpenChildAgents(app, input.parentThreadId),
    childThreadId,
  );
  await app.stores.threads.createChild({
    childThreadId,
    kind: input.kind,
    parentThreadId: input.parentThreadId,
    nowMs,
    source: "internal",
    ...(input.title ? { title: input.title } : undefined),
  });
  if (input.agentName) {
    await app.sql.db().insert(juniorAgentBindings).values({
      childThreadId,
      name: input.agentName,
      parentThreadId: input.parentThreadId,
    });
  }
}

export type ChildTurnInbox = {
  write(message: InboundMessage): Promise<void>;
  wake(message: InboundMessage): Promise<void>;
};

export type ChildAgentDelivery = { turnInbox: ChildTurnInbox };

type ChildAgentWorkOptions = ChildAgentDelivery & {
  threadStore?: ThreadStore | undefined;
  state?: StateAdapter | undefined;
};

async function giveChildAgentWork<T>(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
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
    getChildAgentLockName(work.parentThreadId),
    async () => {
      const prepared = await prepare();
      if (prepared.delivery === "noted" || prepared.delivery === "replay") {
        return prepared;
      }
      await recordSubagentStartedMarker(app, {
        agentName: work.agentName,
        childThreadId: work.childThreadId,
        createdAtMs: work.nowMs,
        input: work.text,
        markerId: message.inboundMessageId,
        parentThreadId: work.parentThreadId,
        parentToolCallId: work.parentToolCallId,
        reasoningLevel: work.reasoningLevel,
        title: work.title,
      });
      await options.turnInbox.write(message);
      return prepared;
    },
  );
  if (prepared.delivery === "noted") {
    return prepared.value;
  }
  await options.turnInbox.wake(message);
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
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  threadId: string,
  turnId: string,
): Promise<boolean> {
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
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  input: SpawnInput,
  child: { threadId: string; kind: string },
): Promise<void> {
  const [sender, config] = await Promise.all([
    readChildThreadSender(app, child.threadId),
    readAgentConfig(app, child.threadId),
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
      `Spawn idempotency key was reused with different input for ${child.threadId}`,
    );
  }
}

export async function spawnChildAgent(
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  rawInput: SpawnChildAgentInput & { parentTurnId: string },
  options: ChildAgentWorkOptions,
  nowMs = Date.now(),
): Promise<{ childThreadId: string }> {
  const { parentTurnId, ...spawnInput } = rawInput;
  const input = spawnChildAgentInputSchema.parse(spawnInput);
  const childThreadId = getSpawnedChildThreadId(
    input.parentThreadId,
    input.idempotencyKey,
  );
  await giveChildAgentWork(
    app,
    {
      ...input,
      childThreadId,
      nowMs,
      text: input.input,
    },
    options,
    async () => {
      const child = await app.stores.threads.get({
        threadId: childThreadId,
      });
      if (child) {
        await assertSameSpawn(app, input, child);
        return { delivery: "replay", value: undefined };
      }
      if (await isStoppedInTurn(app, input.parentThreadId, parentTurnId)) {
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
        .where(eq(juniorThreads.threadId, childThreadId));
      if (input.fork) {
        await commitForkHistory(app, {
          childThreadId,
          parentThreadId: input.parentThreadId,
          parentToolCallId: input.parentToolCallId,
        });
      }
      return { delivery: "new_child", value: undefined };
    },
  );
  return { childThreadId };
}

export async function messageChildAgent(
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  input: {
    actor: Actor;
    actorIdentityId?: string | undefined;
    requesterIdentityId?: string | undefined;
    childThreadId: string;
    credentialContext?: CredentialContext | undefined;
    idempotencyKey: string;
    input: string;
    parentThreadId: string;
    parentToolCallId: string;
    parentTurnId: string;
  },
  options: ChildAgentWorkOptions,
  nowMs = Date.now(),
): Promise<{ delivery: "noted" | "queued" | "started" }> {
  const { parentTurnId, ...work } = input;
  const sender = await readChildThreadSender(app, input.childThreadId);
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
      if (await isStoppedInTurn(app, input.parentThreadId, parentTurnId)) {
        await addThreadNote(app, {
          threadId: input.childThreadId,
          createdAtMs: nowMs,
          key: `stopped-parent-message:${input.parentThreadId}:${input.idempotencyKey}`,
          text: `Your parent agent sent this message while it was stopped, so it started no work: ${input.input}`,
        });
        return { delivery: "noted", value: "noted" as const };
      }
      await assertCanGiveChildWork(app, input.parentThreadId);
      const active = await listOpenChildAgents(app, input.parentThreadId);
      assertChildAgentCapacity(active, input.childThreadId);
      const queued = active.includes(input.childThreadId);
      return {
        delivery: "message",
        value: queued ? ("queued" as const) : ("started" as const),
      };
    },
  );
  return { delivery };
}
