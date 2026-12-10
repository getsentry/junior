import type { AppContext } from "@/app/context-types";
import { randomUUID } from "node:crypto";
import type { StateAdapter } from "chat";
import { eq } from "drizzle-orm";
import * as z from "zod";
import { addConversationNote } from "@/conversations/notes";
import { getConversationStoppedAtMs } from "@/conversations/stop-state";
import type { ConversationStore } from "@/conversations/store";
import { loadTurnStart } from "@/conversations/turn-lifecycle";
import type { CredentialContext } from "@/chat/credentials/context";
import { isStopCancelled } from "@/core/turn/cancel";
import type { Actor } from "@/chat/actor";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import type { InboundMessage } from "@/chat/task-execution/store";
import {
  ensureConversationWake,
  getConversationWorkState,
  hasConversationStop,
} from "@/chat/task-execution/store";
import { juniorAgentBindings, juniorConversations } from "@/db/schema";
import { getAgentBinding } from "./bindings";
import { commitForkHistory } from "./fork-history";
import { readChildConversationSender } from "./child-input";
import { listOpenChildAgents } from "./list";
import { recordSubagentStartedMarker, type SubagentStart } from "./markers";
import {
  agentConfigSchema,
  readAgentConfig,
  type AgentConfig,
} from "@/conversations/agent-config";
import { nextDetailVersion } from "@/conversations/sql/detail-version";
import {
  ChildAgentLimitError,
  AgentNameInUseError,
  AgentStoppedError,
} from "./errors";
import { getChildAgentLockName, getSpawnedChildConversationId } from "./ids";
import {
  appendParentMessage,
  buildParentMessage,
  type ParentMessageDelivery,
} from "./parent-message";
import { spawnChildAgentInputSchema, type SpawnChildAgentInput } from "./types";

/** Cap concurrent active children one parent can keep in flight. */
export const MAX_ACTIVE_CHILD_AGENTS = 8;

type SpawnInput = ReturnType<typeof spawnChildAgentInputSchema.parse>;

/**
 * A stopped child agent cannot start or give work to child agents until its
 * parent gives it new work, which ends the stop. A root Conversation has no
 * agent config, so it always passes.
 */
async function assertCanGiveChildWork(
  app: Pick<AppContext, "sql">,
  parentConversationId: string,
): Promise<void> {
  if (
    (await readAgentConfig(app, parentConversationId)) !== undefined &&
    (await getConversationStoppedAtMs(app, parentConversationId)) !== undefined
  ) {
    throw new AgentStoppedError();
  }
}

/**
 * Throw when giving work to one child agent would put its parent over
 * `MAX_ACTIVE_CHILD_AGENTS`. A child agent is active while its listing shows
 * open work, so a busy child already counts and messages queued for it do not
 * count again. A new or idle child becomes active. This is the only place the
 * rule for which child agents count lives. `active` is the parent's active
 * children from `listOpenChildAgents`.
 */
function assertChildAgentCapacity(
  active: readonly string[],
  childConversationId: string,
): void {
  if (
    active.includes(childConversationId) ||
    active.length < MAX_ACTIVE_CHILD_AGENTS
  ) {
    return;
  }
  throw new ChildAgentLimitError(MAX_ACTIVE_CHILD_AGENTS);
}

/**
 * Create the Conversation of one new child agent and bind its name, after
 * the checks that every new child passes: its parent can give work, the name
 * is free, and the parent has room. Call it under the parent lock, in the
 * same transaction, so no other create can take this name or room first.
 */
async function createChildAgentConversation(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  input: SpawnInput,
  childConversationId: string,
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
    childConversationId,
  );
  await app.stores.conversations.createChild({
    childConversationId,
    kind: input.kind,
    parentConversationId: input.parentConversationId,
    nowMs,
    source: "internal",
    // The spawn title names the child, so title generation skips it.
    ...(input.title ? { title: input.title } : undefined),
  });
  if (input.agentName) {
    await app.sql.db().insert(juniorAgentBindings).values({
      childConversationId,
      name: input.agentName,
      parentConversationId: input.parentConversationId,
    });
  }
}

/**
 * The core Turn inbox of child agents. A parent message is written under the
 * parent lock, in its transaction, and the child wakes after it commits.
 */
export type ChildTurnInbox = {
  write(message: InboundMessage): Promise<void>;
  wake(message: InboundMessage): Promise<void>;
};

/** Main's mailbox and its queue, or a core Turn inbox, gets the messages. */
export type ChildAgentDelivery =
  | { queue: ConversationWorkQueue; turnInbox?: undefined }
  | { queue?: undefined; turnInbox: ChildTurnInbox };

type ChildAgentWorkOptions = ChildAgentDelivery & {
  conversationStore?: ConversationStore | undefined;
  state?: StateAdapter | undefined;
};

/**
 * Give one task or message to a child agent. Under
 * the parent lock, `prepare` runs the checks of its caller. Unless it finds
 * a spawn replay or leaves a note, the parent's `subagent_started` marker
 * and the parent message are written. The message reaches the mailbox under
 * the lock, so the next spawn counts the child as active. The wake runs
 * after the lock commits, so the child's worker reads the new Conversation;
 * a lost wake is recovered like any other stranded mailbox input.
 */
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
      // The marker pairs by the parent message id, so the child's end finds
      // it by key.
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
  await ensureConversationWake(app, {
    conversationId: work.childConversationId,
    conversationStore: options.conversationStore,
    // The only earlier wake of a new child came from a spawn that rolled
    // back, and it may be spent, so a new child gets its own.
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

/** Build the agent config that a spawn stores. */
function spawnAgentConfig(input: SpawnInput): AgentConfig {
  return agentConfigSchema.parse({
    ...(input.agentType ? { agentType: input.agentType } : undefined),
    ...(input.fork ? { fork: true } : undefined),
    ...(input.reasoningLevel
      ? { reasoningLevel: input.reasoningLevel }
      : undefined),
  });
}

/**
 * Return whether a Conversation's current Turn is stopped: its run has a stop
 * request, or the stop came after the Turn started. A stop's time is when its
 * message was sent, so a Turn that started before the stop arrived still has
 * the stop request. Any other stop from before the Turn does not count: a
 * later Turn runs past it, such as one for the reply of a Thread that a
 * person resumed. With no record of the Turn's start, any stop counts.
 */
async function isStoppedInTurn(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  conversationId: string,
  turnId: string,
  state: StateAdapter,
): Promise<boolean> {
  // A stop request on the current run stops it even after a person resumed
  // the Conversation.
  const runId = (await getConversationWorkState({ conversationId, state }))
    ?.execution.runId;
  if (runId && (await hasConversationStop({ conversationId, runId, state }))) {
    return true;
  }
  // A stop of a core Turn writes no run stop request. It cancels the Turn.
  // A core Turn id is a uuid, and main's is not, also after a flip.
  if (
    z.uuid().safeParse(turnId).success &&
    (await isStopCancelled({ executor: app.sql }, turnId))
  ) {
    return true;
  }
  const stoppedAtMs = await getConversationStoppedAtMs(app, conversationId);
  if (stoppedAtMs === undefined) {
    return false;
  }
  const start = await loadTurnStart(app, conversationId, turnId);
  return start === undefined || stoppedAtMs >= start.startedAtMs;
}

/**
 * Check a spawn replay against the child that the first spawn stored: its
 * kind, its name, and its agent config. A replay sends nothing, so the first
 * task, Actor, and credentials stay, and other input there gains no
 * authority.
 */
async function assertSameSpawn(
  app: Pick<AppContext, "sql" | "stores">,
  input: SpawnInput,
  child: { conversationId: string; kind: string },
): Promise<void> {
  const [sender, config] = await Promise.all([
    readChildConversationSender(app, child.conversationId),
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

/**
 * Create or replay one child agent: its Conversation, its binding, its agent
 * config, and its task as a parent message. The spawn's idempotency key
 * names the child Conversation, so a replay finds it in SQL and sends
 * nothing. The child exists in SQL only when its task reached its mailbox in
 * the same transaction.
 */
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
  const childConversationId = getSpawnedChildConversationId(
    input.parentConversationId,
    input.idempotencyKey,
  );
  await giveChildAgentWork(
    app,
    {
      ...input,
      childConversationId,
      nowMs,
      text: input.input,
    },
    options,
    async () => {
      const child = await app.stores.conversations.get({
        conversationId: childConversationId,
      });
      if (child) {
        await assertSameSpawn(app, input, child);
        return { delivery: "replay", value: undefined };
      }
      // A new child has no Turn to read a note, so a stopped parent cannot
      // start one.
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
      await createChildAgentConversation(
        app,
        input,
        childConversationId,
        nowMs,
      );
      await app.sql
        .db()
        .update(juniorConversations)
        .set({
          agentConfig: spawnAgentConfig(input),
          detailVersion: nextDetailVersion,
        })
        .where(eq(juniorConversations.conversationId, childConversationId));
      if (input.fork) {
        await commitForkHistory(app, {
          childConversationId,
          parentConversationId: input.parentConversationId,
          parentToolCallId: input.parentToolCallId,
        });
      }
      return { delivery: "new_child", value: undefined };
    },
  );
  return { childConversationId };
}

/**
 * Give one `messageAgent` message to a child agent, as a parent message. `findChildAgentConversationId` must have found
 * the child under this parent. `queued` means the child already has open
 * work, so it reads the message after that work. While the parent is
 * stopped, the message becomes a Conversation note on the child instead: it
 * starts no work and ends no stop, and the child's next Turn shows it.
 */
export async function messageChildAgent(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  input: {
    actor: Actor;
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
  const sender = await readChildConversationSender(
    app,
    input.childConversationId,
  );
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
        await addConversationNote(app, {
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
