import type { StateAdapter } from "chat";
import type { AppContext } from "@/app/context-types";
import { isDeepStrictEqual } from "node:util";
import { piMessageSchema, type PiMessage } from "@/core/model/pi-messages";
import {
  contextProvenance,
  type ThreadMessageProvenance,
} from "@/threads/provenance";
import type {
  AuthorizationKind,
  ThreadEvent,
  ThreadEventData,
  ThreadEventStore,
} from "@/threads/history";
import {
  authenticationLinkedEvent,
  JUNIOR_NATIVE_EVENT_NAMESPACE,
} from "@/threads/structured-events";
import type { JuniorSqlDatabase } from "@/db/db";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import {
  claimProviderThread,
  type ProviderThreadReference,
} from "@/threads/sql/bindings";
import { withThreadEventLock } from "@/thread-events/lock";
import { startLocationSlackThread } from "@/threads/sql/location";
import { historyItemFromPiMessage } from "@/core/history/items";
import {
  projectThreadEvents,
  type PiThreadEventProjection,
  type PiThreadProjection,
} from "@/chat/pi/thread-events";
import type { PluginTurnContext } from "@/chat/plugins/prompt";
import type { ThreadState } from "@/chat/state/thread";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { appendThreadMessages } from "./messages";

function connectedMcpProvidersFromEvents(
  events: ThreadEvent[],
  credentialSubjectId: string,
): string[] {
  const providers = new Set<string>();
  for (const event of events) {
    if (
      event.data.type === "mcp_provider_connected" &&
      event.data.credentialSubjectId === credentialSubjectId
    ) {
      providers.add(event.data.provider);
    }
  }
  return [...providers].sort((left, right) => left.localeCompare(right));
}

function isUserMessage(message: PiMessage): boolean {
  return (message as { role?: unknown }).role === "user";
}

export class AgentHistoryBranchError extends Error {
  constructor(conversationId: string) {
    super(
      `Agent history for ${conversationId} changed before its committed boundary`,
    );
    this.name = "AgentHistoryBranchError";
  }
}

function normalizeDurableMessage(message: PiMessage): PiMessage {
  return piMessageSchema.parse(JSON.parse(JSON.stringify(message)));
}

function durableMessageIdentity(message: PiMessage): unknown {
  const record = message as {
    role?: unknown;
    timestamp?: unknown;
    content?: unknown;
    toolCallId?: unknown;
    toolName?: unknown;
    isError?: unknown;
  };
  if (record.role === "system") {
    return message;
  }
  if (record.role === "toolResult") {
    return {
      role: "toolResult",
      timestamp: record.timestamp,
      toolCallId: record.toolCallId,
      toolName: record.toolName,
      isError: record.isError,
      content: record.content,
    };
  }
  return {
    role: record.role,
    timestamp: record.timestamp,
    content: record.content,
  };
}

function countDurablePrefix(current: PiMessage[], next: PiMessage[]): number {
  if (next.length < current.length) {
    return countMatchingDeepPrefix(current, next);
  }
  for (let index = 0; index < current.length; index += 1) {
    if (
      !isDeepStrictEqual(
        durableMessageIdentity(current[index]!),
        durableMessageIdentity(next[index]!),
      )
    ) {
      return index;
    }
  }
  return current.length;
}

function countMatchingDeepPrefix(
  left: PiMessage[],
  right: PiMessage[],
): number {
  const limit = Math.min(left.length, right.length);
  for (let index = 0; index < limit; index += 1) {
    if (!isDeepStrictEqual(left[index], right[index])) {
      return index;
    }
  }
  return limit;
}

function resolveCommitProvenance(args: {
  existing: Pick<PiThreadProjection, "messages" | "provenance">;
  nextMessages: PiMessage[];
  matchingPrefix: number;
  explicitProvenance?: ThreadMessageProvenance[];
  trailingMessageProvenance?: ThreadMessageProvenance[];
  newMessageProvenance?: ThreadMessageProvenance;
}): ThreadMessageProvenance[] {
  if (args.explicitProvenance) {
    if (args.explicitProvenance.length !== args.nextMessages.length) {
      throw new Error("commit provenance must align one-to-one with messages");
    }
    return args.explicitProvenance;
  }
  if (args.existing.provenance.length !== args.existing.messages.length) {
    throw new Error("committed provenance must align one-to-one with messages");
  }
  const matchingPrefix = args.matchingPrefix;
  const provenance = args.nextMessages.map((_, index) =>
    index < matchingPrefix
      ? args.existing.provenance[index]!
      : contextProvenance,
  );
  if (args.newMessageProvenance) {
    for (
      let index = args.nextMessages.length - 1;
      index >= matchingPrefix;
      index -= 1
    ) {
      if (isUserMessage(args.nextMessages[index]!)) {
        provenance[index] = args.newMessageProvenance;
        break;
      }
    }
  }
  if (args.trailingMessageProvenance) {
    if (args.trailingMessageProvenance.length > provenance.length) {
      throw new Error(
        "trailing commit provenance cannot exceed committed messages",
      );
    }
    const start = provenance.length - args.trailingMessageProvenance.length;
    for (const [offset, entry] of args.trailingMessageProvenance.entries()) {
      if (start + offset >= matchingPrefix) {
        provenance[start + offset] = entry;
      }
    }
  }
  return provenance;
}

interface ScopedThread {
  conversationId: string;
}

export interface StoredProjection extends PiThreadEventProjection {
  historyVersion: number;
  throughSeq: number;
}

function storedProjection(events: ThreadEvent[]): StoredProjection {
  const last = events.at(-1);
  return {
    ...projectThreadEvents(events),
    historyVersion: last?.historyVersion ?? 0,
    throughSeq: last?.seq ?? -1,
  };
}

export async function loadThreadProjection(
  app: Pick<AppContext, "stores">,
  args: ScopedThread,
): Promise<PiThreadEventProjection> {
  const events = await app.stores.events.loadCurrentHistory(
    args.conversationId,
  );
  return projectThreadEvents(events);
}

export async function openThreadProjection(
  app: Pick<AppContext, "stores">,
  args: ScopedThread,
): Promise<PiThreadProjection> {
  const events = await app.stores.events.loadCurrentHistory(
    args.conversationId,
  );
  return projectThreadEvents(events);
}

export async function loadTurnProjection(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    committedSeq: number;
    includeTail: boolean;
  },
): Promise<StoredProjection | undefined> {
  const eventStore = app.stores.events;
  if (args.committedSeq < 0) {
    return storedProjection(
      await eventStore.loadCurrentHistory(args.conversationId),
    );
  }
  const historyEvents = await eventStore.loadHistoryContaining(
    args.conversationId,
    args.committedSeq,
    args.includeTail ? undefined : args.committedSeq,
  );
  if (!historyEvents) {
    return undefined;
  }
  return storedProjection(historyEvents);
}

export async function loadConnectedMcpProviders(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    credentialSubjectId: string;
  },
): Promise<string[]> {
  const events = await app.stores.events.loadEventsOfType(
    args.conversationId,
    "mcp_provider_connected",
  );
  return connectedMcpProvidersFromEvents(events, args.credentialSubjectId);
}

function messageTimestamp(message: PiMessage): number {
  const timestamp = (message as { timestamp?: unknown }).timestamp;
  return typeof timestamp === "number" ? timestamp : Date.now();
}

export async function commitMessages(
  app: Pick<AppContext, "sql" | "state">,
  args: {
    conversationId: string;
    messages: PiMessage[];
    provenance?: ThreadMessageProvenance[];
    trailingMessageProvenance?: ThreadMessageProvenance[];
    newMessageProvenance?: ThreadMessageProvenance;
    turnContext?: {
      contexts: PluginTurnContext[];
      turnId: string;
    };
    executor?: JuniorSqlDatabase;
    storedProjection?: StoredProjection;
  },
): Promise<{
  committedSeq: number;
  historyVersion: number;
  messageSeqs: number[];
  messages: PiMessage[];
  provenance: ThreadMessageProvenance[];
}> {
  const executor = args.executor ?? app.sql;
  return await withThreadEventLock(executor, args.conversationId, async () =>
    executor.transaction(
      async () => await commitMessagesLocked(args, executor, app.state),
    ),
  );
}

export async function commitAcceptedReply(
  app: Pick<AppContext, "sql" | "state">,
  args: {
    agentMessage?: AssistantMessage;
    conversation: ThreadState;
    conversationMessageId: string;
    conversationId: string;
    providerConversationBindings?: ProviderThreadReference[] | undefined;
    repliedAtMs?: number;
  },
): Promise<void> {
  const executor = app.sql;
  await withThreadEventLock(executor, args.conversationId, async () =>
    executor.transaction(async () => {
      if (args.agentMessage) {
        const agentMessage = normalizeDurableMessage(args.agentMessage);
        await createSqlThreadEventStore(executor, app.state).append(
          args.conversationId,
          [
            {
              idempotencyKey: `message:${args.conversationMessageId}:agent`,
              data: historyItemFromPiMessage(agentMessage, contextProvenance),
              createdAtMs: messageTimestamp(agentMessage),
            },
          ],
        );
      }
      await appendThreadMessages(
        createSqlThreadEventStore(executor, app.state),
        {
          conversation: args.conversation,
          conversationId: args.conversationId,
          ...(args.repliedAtMs === undefined
            ? undefined
            : { repliedAtMs: args.repliedAtMs }),
        },
      );
      /* oxlint-disable no-await-in-loop -- Claims share one transaction and run in binding order. */
      for (const reference of args.providerConversationBindings ?? []) {
        const binding = { conversationId: args.conversationId, ...reference };
        if (await claimProviderThread(executor, binding)) {
          await startLocationSlackThread(executor, binding);
        }
      }
      /* oxlint-enable no-await-in-loop */
    }),
  );
}

async function loadCurrentProjection(
  eventStore: ThreadEventStore,
  conversationId: string,
  base: StoredProjection | undefined,
): Promise<StoredProjection> {
  if (base) {
    const later = await eventStore.loadEventsAfter(
      conversationId,
      base.throughSeq,
    );
    if (
      later.every(
        (event) =>
          event.historyVersion === base.historyVersion &&
          event.data.type !== "history_base",
      )
    ) {
      const tail = projectThreadEvents(later);
      return {
        messages: [...base.messages, ...tail.messages],
        provenance: [...base.provenance, ...tail.provenance],
        seqs: [...base.seqs, ...tail.seqs],
        replacementSeq: tail.replacementSeq ?? base.replacementSeq,
        historyVersion: base.historyVersion,
        throughSeq: later.at(-1)?.seq ?? base.throughSeq,
      };
    }
  }
  return storedProjection(await eventStore.loadCurrentHistory(conversationId));
}

async function commitMessagesLocked(
  args: Parameters<typeof commitMessages>[1],
  executor: JuniorSqlDatabase,
  state: StateAdapter,
): ReturnType<typeof commitMessages> {
  const eventStore = createSqlThreadEventStore(executor, state);
  const current = await loadCurrentProjection(
    eventStore,
    args.conversationId,
    args.storedProjection,
  );
  const nextLocalMessages = args.messages.map(normalizeDurableMessage);
  const matchingPrefix = countDurablePrefix(
    current.messages,
    nextLocalMessages,
  );
  const nextLocalProvenance = resolveCommitProvenance({
    existing: current,
    nextMessages: nextLocalMessages,
    matchingPrefix,
    ...(args.provenance ? { explicitProvenance: args.provenance } : undefined),
    ...(args.trailingMessageProvenance
      ? { trailingMessageProvenance: args.trailingMessageProvenance }
      : undefined),
    ...(args.newMessageProvenance
      ? { newMessageProvenance: args.newMessageProvenance }
      : undefined),
  });
  if (matchingPrefix === current.messages.length) {
    const newMessages = nextLocalMessages.slice(matchingPrefix);
    const turnContext = args.turnContext;
    const turnContextEvents =
      turnContext?.contexts.map((context, index) => ({
        idempotencyKey:
          `turn:${turnContext.turnId}:context:` +
          `${context.pluginName}:${index}`,
        createdAtMs: context.loadedAtMs,
        data: {
          type: "turn_context" as const,
          turnId: turnContext.turnId,
          pluginName: context.pluginName,
          kind: context.kind,
          version: context.version,
          content: context.content,
        },
      })) ?? [];
    const appendedEvents = await eventStore.append(args.conversationId, [
      ...newMessages.map((message, index) => ({
        data: historyItemFromPiMessage(
          message,
          nextLocalProvenance[matchingPrefix + index]!,
        ),
        createdAtMs: messageTimestamp(message),
      })),
      ...turnContextEvents,
    ]);
    const cursor = appendedEvents.at(-1) ?? {
      seq: current.throughSeq,
      historyVersion: current.historyVersion,
    };
    return {
      committedSeq: cursor.seq,
      historyVersion: cursor.historyVersion,
      messageSeqs: [
        ...current.seqs,
        ...appendedEvents
          .slice(0, newMessages.length)
          .map((event) => event.seq),
      ],
      messages: nextLocalMessages,
      provenance: nextLocalProvenance,
    };
  }
  throw new AgentHistoryBranchError(args.conversationId);
}

async function appendHostFactOnce(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    data: ThreadEventData & {
      type:
        | "mcp_provider_connected"
        | "skill_loaded"
        | "authorization_requested"
        | "authorization_completed";
    };
    idempotencyKey: string;
    isSameFact: (data: ThreadEvent["data"]) => boolean;
  },
): Promise<void> {
  const eventStore = app.stores.events;
  const events = await eventStore.loadEventsOfType(
    args.conversationId,
    args.data.type,
  );
  if (
    events.some(
      (event) =>
        event.idempotencyKey === undefined && args.isSameFact(event.data),
    )
  ) {
    return;
  }
  await eventStore.append(args.conversationId, [
    {
      idempotencyKey: args.idempotencyKey,
      data: args.data,
      createdAtMs: Date.now(),
    },
  ]);
}

export async function recordMcpProviderConnected(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    provider: string;
    credentialSubjectId: string;
  },
): Promise<void> {
  await appendHostFactOnce(app, {
    conversationId: args.conversationId,
    idempotencyKey: `mcp_provider_connected:${args.provider}:${args.credentialSubjectId}`,
    data: {
      type: "mcp_provider_connected",
      provider: args.provider,
      credentialSubjectId: args.credentialSubjectId,
    },
    isSameFact: (data) =>
      data.type === "mcp_provider_connected" &&
      data.provider === args.provider &&
      data.credentialSubjectId === args.credentialSubjectId,
  });
}

export async function recordSkillLoaded(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    skillName: string;
  },
): Promise<void> {
  await appendHostFactOnce(app, {
    conversationId: args.conversationId,
    idempotencyKey: `skill_loaded:${args.skillName}`,
    data: { type: "skill_loaded", skillName: args.skillName },
    isSameFact: (data) =>
      data.type === "skill_loaded" && data.skillName === args.skillName,
  });
}

export async function loadThreadSkillNames(
  app: Pick<AppContext, "stores">,
  conversationId: string,
): Promise<string[]> {
  const events = await app.stores.events.loadEventsOfType(
    conversationId,
    "skill_loaded",
  );
  return [
    ...new Set(
      events.flatMap((event) =>
        event.data.type === "skill_loaded" ? [event.data.skillName] : [],
      ),
    ),
  ];
}

export async function recordAuthorizationRequested(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    kind: AuthorizationKind;
    provider: string;
    actorId: string;
    authorizationId: string;
    delivery: "private_link_sent" | "private_link_reused";
    link?: {
      turnId: string;
      scope?: string;
      expiresAtMs: number;
      authSessionId?: string;
    };
  },
): Promise<void> {
  await appendHostFactOnce(app, {
    conversationId: args.conversationId,
    idempotencyKey: args.link
      ? `authorization_requested:${args.authorizationId}:${args.link.expiresAtMs}`
      : `authorization_requested:${args.authorizationId}`,
    data: {
      type: "authorization_requested",
      kind: args.kind,
      provider: args.provider,
      actorId: args.actorId,
      authorizationId: args.authorizationId,
      delivery: args.delivery,
      ...args.link,
    },
    isSameFact: (data) =>
      data.type === "authorization_requested" &&
      data.authorizationId === args.authorizationId,
  });
}

export async function recordAuthorizationCompleted(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    kind: AuthorizationKind;
    provider: string;
    actorId: string;
    authorizationId: string;
    expiresAtMs?: number;
  },
): Promise<void> {
  await appendHostFactOnce(app, {
    conversationId: args.conversationId,
    idempotencyKey:
      args.expiresAtMs === undefined
        ? `authorization_completed:${args.authorizationId}`
        : `authorization_completed:${args.authorizationId}:${args.expiresAtMs}`,
    data: {
      type: "authorization_completed",
      kind: args.kind,
      provider: args.provider,
      actorId: args.actorId,
      authorizationId: args.authorizationId,
    },
    isSameFact: (data) =>
      data.type === "authorization_completed" &&
      data.authorizationId === args.authorizationId,
  });
}

type AuthenticationLinkedArgs = {
  accountLabel?: string;
  actorId: string;
  authorizationId?: string;
  conversationId: string;
  provider: string;
  providerLabel?: string;
  turnId?: string;
};

function authenticationLinkedIdempotencyKey(args: {
  actorId: string;
  authorizationId?: string | undefined;
  provider: string;
}): string {
  if (args.authorizationId) {
    return `native:${JUNIOR_NATIVE_EVENT_NAMESPACE}:authentication_linked:authorization:${args.authorizationId}`;
  }
  return (
    `native:${JUNIOR_NATIVE_EVENT_NAMESPACE}:authentication_linked:` +
    `${args.provider}:actor:${args.actorId}`
  );
}

export async function recordAuthenticationLinked(
  app: Pick<AppContext, "stores">,
  args: AuthenticationLinkedArgs,
): Promise<void> {
  const content = authenticationLinkedEvent.parse({
    actorId: args.actorId,
    provider: args.provider,
    ...(args.accountLabel ? { accountLabel: args.accountLabel } : undefined),
    ...(args.authorizationId
      ? { authorizationId: args.authorizationId }
      : undefined),
    ...(args.providerLabel ? { providerLabel: args.providerLabel } : undefined),
  });
  await app.stores.events.append(args.conversationId, [
    {
      createdAtMs: Date.now(),
      idempotencyKey: authenticationLinkedIdempotencyKey(args),
      data: {
        type: "structured_event",
        namespace: JUNIOR_NATIVE_EVENT_NAMESPACE,
        name: authenticationLinkedEvent.eventName,
        version: authenticationLinkedEvent.version,
        ...(args.turnId ? { turnId: args.turnId } : undefined),
        content,
      },
    },
  ]);
}

export async function recordSubscribedReplyRoute(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    costUsd: number;
    reason: string;
    runId: string;
    shouldReply: boolean;
    shouldUnsubscribe?: boolean;
  },
): Promise<void> {
  await app.stores.events.append(args.conversationId, [
    {
      idempotencyKey: `native:${JUNIOR_NATIVE_EVENT_NAMESPACE}:passive_reply_routed:${args.runId}`,
      createdAtMs: Date.now(),
      data: {
        type: "structured_event",
        namespace: JUNIOR_NATIVE_EVENT_NAMESPACE,
        name: "passive_reply_routed",
        version: 1,
        content: {
          costUsd: args.costUsd,
          reason: args.reason,
          shouldReply: args.shouldReply,
          ...(args.shouldUnsubscribe !== undefined
            ? { shouldUnsubscribe: args.shouldUnsubscribe }
            : undefined),
        },
      },
    },
  ]);
}

export async function recordToolExecutionStarted(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    createdAtMs?: number;
    idempotencyKey: string | undefined;
    toolCallId: string;
    toolName: string;
  },
): Promise<void> {
  await app.stores.events.append(args.conversationId, [
    {
      data: {
        type: "tool_execution_started",
        toolCallId: args.toolCallId,
        toolName: args.toolName,
      },
      idempotencyKey: args.idempotencyKey,
      createdAtMs: args.createdAtMs ?? Date.now(),
    },
  ]);
}

function attachmentsDeliveredIdempotencyKey(args: {
  attachments: Array<{ id: string }>;
  conversationId: string;
  toolCallId?: string;
  turnId?: string;
}): string {
  if (args.toolCallId) {
    return `attachments_delivered:tool:${args.toolCallId}`;
  }
  if (args.turnId) {
    return (
      `attachments_delivered:turn:${args.turnId}:` +
      args.attachments
        .map((attachment) => attachment.id)
        .sort()
        .join(",")
    );
  }
  return (
    `attachments_delivered:${args.conversationId}:` +
    args.attachments
      .map((attachment) => attachment.id)
      .sort()
      .join(",")
  );
}

export async function recordAttachmentsDelivered(
  app: Pick<AppContext, "stores">,
  args: {
    attachments: Array<{
      bytes: number;
      contentType: string;
      filename: string;
      id: string;
    }>;
    conversationId: string;
    createdAtMs?: number;
    toolCallId?: string;
    turnId?: string;
  },
): Promise<void> {
  if (args.attachments.length === 0) return;
  await app.stores.events.append(args.conversationId, [
    {
      idempotencyKey: attachmentsDeliveredIdempotencyKey({
        attachments: args.attachments,
        conversationId: args.conversationId,
        ...(args.toolCallId ? { toolCallId: args.toolCallId } : undefined),
        ...(args.turnId ? { turnId: args.turnId } : undefined),
      }),
      data: {
        type: "attachments_delivered",
        attachments: args.attachments.map((attachment) => ({
          id: attachment.id,
          filename: attachment.filename,
          contentType: attachment.contentType,
          bytes: attachment.bytes,
        })),
        ...(args.toolCallId ? { toolCallId: args.toolCallId } : undefined),
        ...(args.turnId ? { turnId: args.turnId } : undefined),
      },
      createdAtMs: args.createdAtMs ?? Date.now(),
    },
  ]);
}

export async function recordGuardianActionReviewed(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    turnId: string;
    toolCallId: string;
    toolName: string;
    costUsd?: number | undefined;
    decision: "allow" | "ask" | "deny";
    rule?: string | undefined;
    reason?: string | undefined;
  },
): Promise<void> {
  await app.stores.events.append(args.conversationId, [
    {
      data: {
        type: "guardian_action_reviewed",
        turnId: args.turnId,
        toolCallId: args.toolCallId,
        toolName: args.toolName,
        ...(args.costUsd !== undefined ? { costUsd: args.costUsd } : undefined),
        decision: args.decision,
        ...(args.rule ? { rule: args.rule } : undefined),
        ...(args.reason ? { reason: args.reason } : undefined),
      },
      createdAtMs: Date.now(),
    },
  ]);
}
