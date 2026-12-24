import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import { setThreadStatus } from "@/threads/sql/stored-status";
import {
  createEventSource,
  createWebSource,
  type Actor,
  type Source,
} from "@sentry/junior-plugin-api";
import { createHash } from "node:crypto";
import { readMessageAttachments } from "@/chat/attachments/input";
import {
  getDispatchIdForThread,
  getDispatchRecord,
} from "@/chat/dispatches/store";
import {
  readParentMessage,
  type ParentMessage,
} from "@/turn-inputs/parent-message-input";
import { readAgentConfig } from "@/threads/sql/agent-config";
import {
  isTopLevel,
  showsWorkingWhenAccepted,
  steersOnlyOwnTurn,
  turnBehavior,
} from "@/threads/kind-behavior";
import type { ThreadStore } from "@/threads/store";
import type { CredentialSubject } from "@/chat/credentials/context";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import {
  isEventMailboxMetadata,
  type EventMailboxMetadata,
} from "@/chat/events/mailbox-metadata";
import {
  watchCreatorSchema,
  type EventTaskFacts,
  type WatchCreator,
} from "@/chat/events/watch-creator";
import {
  resolveActorIdentityId,
  SYSTEM_IDENTITY_ID,
} from "@/chat/identities/actor";
import type {
  AppendInboundMessageResult,
  InboundMessage,
} from "@/turn-inputs/inbound-message";
import { readInboundMessageSender } from "@/turn-records/message-sender";
import type { ChildTurnInbox } from "@/turn-inputs/inbound-message";
import type { TurnDestination } from "@/db/schema/turn-inbox";
import type { EngineContext } from "@/core/engine-context";
import { TURN_SCOPED_PAYLOAD_FIELD } from "@/core/turn/inbox";
import { INPUT_MESSAGE_PAYLOAD_FIELD } from "@/core/turn/input-messages";
import { touchThreadActivity } from "@/threads/sql/thread-row";
import {
  wakeForInput,
  writeExclusiveInput,
  writeInput,
} from "@/core/turn/schedule";
import {
  dispatchVisibleMessage,
  webVisibleMessage,
} from "@/turn-inputs/visible-message";
import {
  inputMessageOf,
  parentVisibleMessage,
  withMessageAuthor,
  type VisibleMessage,
} from "@/turn-records/input-message";
import { schedulingContext } from "@/turn-records/scheduling";
import { eventRequesterIdentityId } from "@/turn-inputs/event-requester";
import { turnGroupKey } from "@/turn-inputs/group-key";
import {
  eventDestinations,
  keyedDestinations,
  withDestinationKey,
} from "@/turn-inputs/input-destinations";
import { keepFilesOfDuplicateInput } from "@/turn-inputs/input-redelivery";
import { inputRequesterIdentityId } from "@/turn-records/input-requester";
import {
  turnInputPayloadWriteSchema,
  type TurnInputPayload,
} from "@/turn-records/input-payload";

export type InputFacts = {
  actor: Actor;
  actorIdentityId: string | undefined;
  requesterIdentityId?: string | undefined;
  authorIsBot?: true | undefined;
  credentialSubject?: CredentialSubject | undefined;
  destination: TurnDestination | null;
  destinationKey: string | null;
  answerDestinations?: TurnInputPayload["answerDestinations"];
  automationSkill?: TurnInputPayload["automationSkill"];
  replyAttribution?: TurnInputPayload["replyAttribution"];
  slackChannel?: TurnInputPayload["slackChannel"];
  slackFiles?: TurnInputPayload["slackFiles"];
  storedAttachments?: TurnInputPayload["storedAttachments"];
  artifactComments?: TurnInputPayload["artifactComments"];
  slackReceipt?: true | undefined;
  slackActionToken?: string | undefined;
  watch?: { creator: WatchCreator; task: EventTaskFacts } | undefined;
  eventTask?: TurnInputPayload["eventTask"];
  groupPartition?: string | undefined;
  parentMessage?: TurnInputPayload["parentMessage"];
  agentUpdate?: TurnInputPayload["agentUpdate"];
  visibleMessage: VisibleMessage;
  messageId?: string | undefined;
  source: Source;
  text: string;
};

type IngressDeps = {
  threadStore: ThreadStore;
};

async function webVisibility(
  threadStore: ThreadStore,
  threadId: string,
): Promise<"private" | "public"> {
  const thread = await threadStore.get({ threadId });
  const visibility =
    !thread || isTopLevel(thread)
      ? thread?.visibility
      : (thread.visibility ?? "private");
  return visibility === "private" ? "private" : "public";
}

async function webFacts(
  message: InboundMessage,
  { threadStore }: IngressDeps,
): Promise<InputFacts> {
  const { actor } = message.input;
  if (!actor) throw new Error("Web input requires an actor");
  const storedAttachments = readMessageAttachments(message.input.attachments);
  const visible = webVisibleMessage(message, actor);
  return {
    actor,
    messageId: visible.id,
    visibleMessage: visible.message,
    actorIdentityId: message.input.authorIdentityId,
    destination: null,
    destinationKey: null,
    source: createWebSource(
      message.threadId,
      await webVisibility(threadStore, message.threadId),
    ),
    ...(storedAttachments.length ? { storedAttachments } : undefined),
    ...(message.input.artifactComments
      ? { artifactComments: message.input.artifactComments }
      : undefined),
    text: message.input.text,
  };
}

function eventPartition(
  { input }: InboundMessage,
  requesterIdentityId: string | undefined,
): string {
  return [input.authorId, requesterIdentityId].filter(Boolean).join(":");
}

async function eventFacts(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  message: InboundMessage,
  { threadStore }: IngressDeps,
): Promise<InputFacts> {
  const { metadata } = message.input;
  if (!isEventMailboxMetadata(metadata)) {
    throw new Error("Event input has invalid metadata");
  }
  const [
    { readEventTaskFacts, timerWatchCredentialSubject },
    { childInputActor },
    { eventVisibleMessage },
  ] = await Promise.all([
    import("./event-input"),
    import("@/turn-inputs/sender-actors"),
    import("@/turn-inputs/event-message"),
  ]);
  const creator = watchCreatorSchema.safeParse(metadata.watchCreator).data;
  const saved = readEventTaskFacts(message);
  const task = saved?.facts;
  const [{ destination, answerDestinations }, childActor, requesterIdentityId] =
    await Promise.all([
      eventDestinations(threadStore, message.threadId),
      childInputActor(app, message),
      eventRequesterIdentityId(app, message, metadata),
    ]);
  return {
    actor: childActor ?? EVENT_SYSTEM_ACTOR,
    ...(childActor
      ? {
          agentUpdate: agentUpdateOf(metadata, mailboxSenderTurnId(message)),
        }
      : undefined),
    actorIdentityId: childActor
      ? await resolveActorIdentityId(app, app.sql, childActor)
      : (message.input.authorIdentityId ?? SYSTEM_IDENTITY_ID),
    requesterIdentityId,
    groupPartition: eventPartition(message, requesterIdentityId),
    credentialSubject: timerWatchCredentialSubject(app, message.threadId, [
      message,
    ]),
    ...withDestinationKey(destination),
    ...(answerDestinations ? { answerDestinations } : undefined),
    source: createEventSource(metadata.event),
    text: message.input.text,
    visibleMessage: eventVisibleMessage(message),
    ...(creator && task ? { watch: { creator, task } } : undefined),
    ...(saved
      ? { eventTask: { watchId: saved.watchId, facts: saved.facts } }
      : undefined),
  };
}

async function dispatchFacts(
  app: Pick<BaseContext, "state">,
  message: InboundMessage,
  { threadStore }: IngressDeps,
): Promise<InputFacts> {
  const dispatchId = getDispatchIdForThread(message.threadId);
  const [dispatch, conversation] = await Promise.all([
    dispatchId ? getDispatchRecord(app, dispatchId) : undefined,
    threadStore.get({ threadId: message.threadId }),
  ]);
  if (!dispatch) {
    throw new Error(`No dispatch for ${message.threadId}`);
  }
  const gated =
    conversation &&
    turnBehavior({
      kind: conversation.kind,
      hasParent: !isTopLevel(conversation),
      personInput: false,
    }).gated;
  return {
    actor: dispatch.actor,
    actorIdentityId: message.input.authorIdentityId ?? SYSTEM_IDENTITY_ID,
    credentialSubject: dispatch.credentialSubject,
    ...withDestinationKey(gated ? null : dispatch.destination),
    ...(gated
      ? {
          answerDestinations: keyedDestinations(
            dispatch.outcomes
              ? dispatch.outcomes.map((outcome) => outcome.destination)
              : [dispatch.destination],
          ),
        }
      : undefined),
    ...(dispatch.skill ? { automationSkill: dispatch.skill } : undefined),
    ...(dispatch.replyAttribution
      ? { replyAttribution: dispatch.replyAttribution }
      : undefined),
    visibleMessage: dispatchVisibleMessage(dispatch),
    source: dispatch.source,
    text: dispatch.input,
  };
}

async function parentMessageFacts(
  app: Pick<BaseContext, "sql" | "state">,
  message: InboundMessage,
): Promise<InputFacts> {
  const parentMessage = readParentMessage(message);
  if (!parentMessage) {
    throw new Error("Internal input is not a parent message");
  }
  const config = await readAgentConfig(app, message.threadId);
  return {
    actor: parentMessage.actor,
    actorIdentityId:
      parentMessage.actorIdentityId ??
      (await resolveActorIdentityId(app, app.sql, parentMessage.actor)),
    requesterIdentityId: parentMessage.requesterIdentityId,
    destination: null,
    destinationKey: null,
    groupPartition: parentMessagePartition(parentMessage),
    parentMessage: {
      parentToolCallId: parentMessage.parentToolCallId,
      ...(config?.agentType ? { agentType: config.agentType } : undefined),
      ...(parentMessage.fork ? { fork: true } : undefined),
      ...(parentMessage.credentialContext
        ? { credentialContext: parentMessage.credentialContext }
        : undefined),
    },
    visibleMessage: parentVisibleMessage(
      parentMessage.parentThreadId,
      message.input.text,
    ),
    source: {
      kind: "parent_message",
      parentThreadId: parentMessage.parentThreadId,
    },
    text: message.input.text,
  };
}

function parentMessagePartition({
  actor,
  credentialContext,
  requesterIdentityId,
}: ParentMessage): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        actor,
        credentialContext ?? null,
        requesterIdentityId ?? null,
      ]),
    )
    .digest("base64url");
}

async function inputFacts(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  message: InboundMessage,
  deps: IngressDeps,
): Promise<InputFacts> {
  switch (message.source) {
    case "web":
      return await webFacts(message, deps);
    case "event":
      return await eventFacts(app, message, deps);
    case "plugin":
      return await dispatchFacts(app, message, deps);
    case "internal":
      return await parentMessageFacts(app, message);
    default:
      throw new Error(`Core has no input for ${message.source} messages`);
  }
}

async function coreInput(
  app: Pick<BaseContext, "sql" | "state"> & Pick<PluginsContext, "plugins">,
  message: InboundMessage,
  facts: InputFacts,
) {
  const { runtimeInput } = message.input;
  const inputMessage = await withMessageAuthor(app, app.sql, {
    threadId: message.threadId,
    message: inputMessageOf({
      messageId: facts.messageId,
      facts,
      source: facts.source,
      visible: facts.visibleMessage,
    }),
    nowMs: message.createdAtMs,
  });
  return {
    threadId: message.threadId,
    actorIdentityId: facts.actorIdentityId ?? null,
    requesterIdentityId: inputRequesterIdentityId(facts) ?? null,
    groupKey: facts.actorIdentityId
      ? turnGroupKey(facts.actorIdentityId, facts.source, facts.groupPartition)
      : `input:${message.inboundMessageId}`,
    payload: turnInputPayloadWriteSchema.parse({
      text: facts.text,
      actor: facts.actor,
      receivedAtMs: message.receivedAtMs,
      ...(facts.credentialSubject
        ? { credentialSubject: facts.credentialSubject }
        : undefined),
      ...(facts.authorIsBot ? { authorIsBot: true } : undefined),
      ...(facts.slackChannel
        ? { slackChannel: facts.slackChannel }
        : undefined),
      ...(facts.slackReceipt ? { slackReceipt: true } : undefined),
      ...(facts.slackFiles ? { slackFiles: facts.slackFiles } : undefined),
      ...(facts.slackActionToken
        ? {
            [TURN_SCOPED_PAYLOAD_FIELD]: {
              slackActionToken: facts.slackActionToken,
            },
          }
        : undefined),
      ...(facts.storedAttachments
        ? { storedAttachments: facts.storedAttachments }
        : undefined),
      ...(facts.artifactComments
        ? { artifactComments: facts.artifactComments }
        : undefined),
      ...(facts.watch ? { watch: facts.watch } : undefined),
      ...(facts.eventTask ? { eventTask: facts.eventTask } : undefined),
      ...(facts.answerDestinations
        ? { answerDestinations: facts.answerDestinations }
        : undefined),
      ...(facts.automationSkill
        ? { automationSkill: facts.automationSkill }
        : undefined),
      ...(facts.replyAttribution
        ? { replyAttribution: facts.replyAttribution }
        : undefined),
      ...(facts.parentMessage
        ? { parentMessage: facts.parentMessage }
        : undefined),
      ...(facts.agentUpdate ? { agentUpdate: facts.agentUpdate } : undefined),
      [INPUT_MESSAGE_PAYLOAD_FIELD]: inputMessage,
      ...(runtimeInput ? { runtimeInput } : undefined),
    }),
    idempotencyKey: message.inboundMessageId,
    sentAt: new Date(message.createdAtMs),
    source: facts.source,
    destination: facts.destination,
    destinationKey: facts.destinationKey,
    delivery:
      message.delivery === "interrupt" && steersOnlyOwnTurn(message.source)
        ? ("steer" as const)
        : message.delivery,
    ...(message.traceContext
      ? {
          traceContext: {
            trace: message.traceContext.sentryTrace,
            ...(message.traceContext.baggage
              ? { baggage: message.traceContext.baggage }
              : undefined),
          },
        }
      : undefined),
  };
}

type AppendApp = Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
  Pick<ThreadsContext, "stores"> &
  Pick<PluginsContext, "plugins">;

export async function appendInput(
  app: AppendApp,
  message: InboundMessage,
  facts: InputFacts,
): Promise<AppendInboundMessageResult> {
  const duplicate = await appendAcceptedInput(
    schedulingContext(app),
    await coreInput(app, message, facts),
    showsWorkingWhenAccepted(message.source),
  );
  return { status: duplicate ? "duplicate" : "appended" };
}

export async function appendCoreInboundMessage(
  app: AppendApp,
  message: InboundMessage,
  deps: IngressDeps,
): Promise<AppendInboundMessageResult> {
  return await appendInput(app, message, await inputFacts(app, message, deps));
}

async function writeShowingWork<I extends { threadId: string }, R>(
  engine: ReturnType<typeof schedulingContext>,
  input: I,
  showsWorking: boolean,
  write: (input: I) => Promise<R>,
): Promise<R> {
  return await engine.executor.transaction(async () => {
    const result = await write(input);
    if (result === "written" && showsWorking) {
      await setThreadStatus(engine.executor.db(), [input.threadId], {
        status: "working",
      });
    }
    return result;
  });
}

async function writeSavedInput(
  { executor }: Pick<EngineContext, "executor">,
  input: Awaited<ReturnType<typeof coreInput>>,
): Promise<{ duplicate: boolean }> {
  const written = await writeInput({ executor }, input);
  if (!written.duplicate) {
    await touchThreadActivity(executor, input.threadId, input.sentAt);
  }
  return written;
}

async function appendAcceptedInput(
  engine: ReturnType<typeof schedulingContext>,
  input: Awaited<ReturnType<typeof coreInput>>,
  showsWorking: boolean,
): Promise<boolean> {
  const written = await writeShowingWork(
    engine,
    input,
    showsWorking,
    async (i) => {
      if (!(await writeSavedInput(engine, i)).duplicate) return "written";
      await keepFilesOfDuplicateInput(engine, i);
      return "duplicate";
    },
  );
  await wakeForInput(engine, input);
  return written === "duplicate";
}

export async function appendExclusiveCoreInboundMessage(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  message: InboundMessage,
  deps: IngressDeps,
): Promise<AppendInboundMessageResult | { status: "active" }> {
  const engine = schedulingContext(app);
  const facts = await inputFacts(app, message, deps);
  const input = await coreInput(app, message, facts);
  const written = await writeShowingWork(
    engine,
    input,
    showsWorkingWhenAccepted(message.source),
    async (i) => {
      const result = await writeExclusiveInput(engine, i);
      if (result === "written") {
        await touchThreadActivity(engine.executor, i.threadId, i.sentAt);
      }
      return result;
    },
  );
  if (written === "active") return { status: "active" };
  await wakeForInput(engine, input);
  return { status: written === "written" ? "appended" : "duplicate" };
}

export async function appendInputs(
  app: AppendApp,
  inputs: readonly { message: InboundMessage; facts: InputFacts }[],
): Promise<void> {
  const last = inputs.at(-1);
  if (!last) return;
  const engine = schedulingContext(app);
  const records: Awaited<ReturnType<typeof coreInput>>[] = [];
  for (const { message, facts } of inputs) {
    // oxlint-disable-next-line no-await-in-loop -- Build inputs in arrival order.
    records.push(await coreInput(app, message, facts));
  }
  await engine.executor.transaction(async () => {
    for (const record of records) {
      // oxlint-disable-next-line no-await-in-loop -- Write inputs in arrival order.
      await writeSavedInput(engine, record);
    }
  });
  await wakeForInput(engine, {
    threadId: last.message.threadId,
    idempotencyKey: last.message.inboundMessageId,
  });
}

export async function writeCoreParentMessage(
  app: Pick<BaseContext, "sql" | "state"> & Pick<PluginsContext, "plugins">,
  message: InboundMessage,
): Promise<void> {
  await writeSavedInput(
    { executor: app.sql },
    await coreInput(app, message, await parentMessageFacts(app, message)),
  );
}

export type AgentInputSender = {
  childActor?: Actor | undefined;
  senderTurnId: string;
};

function agentUpdateOf(
  metadata: EventMailboxMetadata,
  senderTurnId: string,
): NonNullable<TurnInputPayload["agentUpdate"]> {
  return {
    senderThreadId: metadata.event.identifier,
    senderTurnId,
    ...(metadata.event.status === "stopped" ? { stopped: true } : undefined),
  };
}

function mailboxSenderTurnId(message: InboundMessage): string {
  const sender = readInboundMessageSender(message);
  if (!sender) {
    throw new Error("A child's mailbox input has no sending Turn");
  }
  return sender.turnId;
}

async function agentInputFacts(
  app: Pick<BaseContext, "sql" | "state"> & Pick<ThreadsContext, "stores">,
  message: InboundMessage,
  { childActor, senderTurnId }: AgentInputSender,
): Promise<InputFacts> {
  const { metadata } = message.input;
  if (!isEventMailboxMetadata(metadata)) {
    throw new Error("Agent input has invalid metadata");
  }
  const [
    { destination, answerDestinations },
    requesterIdentityId,
    { eventVisibleMessage },
  ] = await Promise.all([
    eventDestinations(app.stores.threads, message.threadId),
    eventRequesterIdentityId(app, message, metadata),
    import("@/turn-inputs/event-message"),
  ]);
  return {
    actor: childActor ?? EVENT_SYSTEM_ACTOR,
    ...(childActor
      ? { agentUpdate: agentUpdateOf(metadata, senderTurnId) }
      : undefined),
    actorIdentityId: childActor
      ? await resolveActorIdentityId(app, app.sql, childActor)
      : (message.input.authorIdentityId ?? SYSTEM_IDENTITY_ID),
    requesterIdentityId,
    groupPartition: eventPartition(message, requesterIdentityId),
    ...withDestinationKey(destination),
    ...(answerDestinations ? { answerDestinations } : undefined),
    source: createEventSource(metadata.event),
    text: message.input.text,
    visibleMessage: eventVisibleMessage(message),
  };
}

export async function writeCoreAgentInput(
  app: Pick<BaseContext, "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  message: InboundMessage,
  sender: AgentInputSender,
): Promise<void> {
  await writeSavedInput(
    { executor: app.sql },
    await coreInput(app, message, await agentInputFacts(app, message, sender)),
  );
}

export async function appendCoreAgentInput(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  message: InboundMessage,
  sender: AgentInputSender,
): Promise<void> {
  const engine = schedulingContext(app);
  const input = await coreInput(
    app,
    message,
    await agentInputFacts(app, message, sender),
  );
  await writeSavedInput(engine, input);
  await wakeForInput(engine, input);
}

export async function wakeCoreInput(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  message: Pick<InboundMessage, "threadId" | "inboundMessageId">,
): Promise<void> {
  await wakeForInput(schedulingContext(app), {
    threadId: message.threadId,
    idempotencyKey: message.inboundMessageId,
  });
}

export function coreTurnInbox(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
): ChildTurnInbox {
  return {
    write: async (message) => await writeCoreParentMessage(app, message),
    wake: async (message) => await wakeCoreInput(app, message),
  };
}
