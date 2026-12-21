import { answerProviderDefaultConfig } from "./provider-default-config";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { joinSlackThreads } from "./slack-activity";
import type { AppContext } from "@/app/context-types";
import {
  createEventSource,
  createSlackSource,
  createWebSource,
  exactDestinationKey,
  type Actor,
  type Source,
} from "@sentry/junior-plugin-api";
import { createHash } from "node:crypto";
import { Message } from "chat";
import { createSlackActor, type SlackActor, type WebActor } from "@/chat/actor";
import { readMessageAttachments } from "@/chat/attachments/input";
import {
  getDispatchIdForThread,
  getDispatchRecord,
} from "@/chat/agent-dispatch/store";
import {
  readParentMessage,
  type ParentMessage,
} from "@/chat/child-agents/parent-message-input";
import { readAgentConfig } from "@/threads/agent-config";
import { resolveDestinationVisibility } from "@/threads/destination-visibility";
import { assertThreadTakesDestination } from "@/threads/destination-rule";
import { ownsWholeChannel } from "@/threads/sql/bindings";
import {
  isTopLevel,
  showsWorkingWhenAccepted,
  steersOnlyOwnTurn,
  turnBehavior,
} from "@/threads/kind-behavior";
import type { ThreadStore } from "@/threads/store";
import { legacyWebMailboxMetadataSchema } from "@/threads/web-mailbox";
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
import { resolveSlackChannelFacts } from "@/chat/slack/channel-facts";
import { stripLeadingBotMention } from "@/chat/runtime/slack-message";
import { saveSlackActorAvatar } from "@/chat/slack/avatar";
import { readSlackRawMessageContext } from "@/chat/slack/context";
import { threadVisibilityFromSlackChannelType } from "@/chat/slack/channel-context";
import {
  parseContent,
  replaceTopLevelText,
  slackDisplayText,
} from "@/chat/slack/message/content";
import { stripLeadingSteeringOverride } from "@/chat/slack/message-control";
import { lookupSlackUser } from "@/chat/slack/user";
import type {
  AppendInboundMessageResult,
  InboundMessage,
} from "@/turn-steps/inbound-message";
import { readInboundMessageSender } from "@/turn-steps/message-sender";
import type { ChildTurnInbox } from "@/chat/child-agents/create";
import { parseSlackMetadata } from "@/chat/slack/message/metadata";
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
  isExplicitSlackMention,
  slackVisibleMessage,
  webVisibleMessage,
} from "./visible-message";
import {
  inputMessageOf,
  parentVisibleMessage,
  withMessageAuthor,
  type VisibleMessage,
} from "./input-message";
import { createEngineContext } from "./engine-context";
import { eventRequesterIdentityId } from "./event-requester";
import { turnGroupKey } from "./group-key";
import {
  eventDestinations,
  keyedDestinations,
  withDestinationKey,
} from "./input-destinations";
import { keepFilesOfDuplicateInput } from "./input-redelivery";
import { inputRequesterIdentityId } from "./input-requester";
import {
  turnInputPayloadSchema,
  type SlackFile,
  type TurnInputPayload,
} from "./input-payload";

type InputFacts = {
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
  compat__slackText?: TurnInputPayload["compat__slackText"];
  source: Source;
  text: string;
};

export type CoreIngressDeps = {
  threadStore: ThreadStore;
  slackBotUserId?: string | undefined;
  slackReceipt?: true;
};

type IngressContext = CoreIngressDeps & {
  botUserName: string;
  engine: EngineContext;
};

async function slackFacts(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  message: InboundMessage,
  context: IngressContext,
): Promise<InputFacts & Required<Pick<InputFacts, "compat__slackText">>> {
  const { destination } = message;
  const { authorId, metadata } = message.input;
  if (destination?.platform !== "slack" || !authorId) {
    throw new Error("Slack input requires a Slack Destination and an author");
  }
  assertThreadTakesDestination(
    await app.stores.threads.get({
      threadId: message.threadId,
    }),
    destination,
  );
  const saved = parseSlackMetadata(metadata);
  if (!saved) throw new Error("Slack input has invalid metadata");
  const slackMessage = Message.fromJSON(saved.message);
  const text = slackInputText(slackMessage, context);
  const raw = readSlackRawMessageContext(saved.message);
  const inCodeChannel = await ownsWholeChannel(app.sql, {
    provider: "slack",
    providerDestinationId: destination.channelId,
    providerTenantId: destination.teamId,
    threadId: message.threadId,
  });
  const repliedTs =
    raw?.threadTs !== raw?.messageTs ? raw?.threadTs : undefined;
  const threadTs = inCodeChannel
    ? repliedTs
    : (raw?.threadTs ?? raw?.messageTs);
  const channelFacts = await resolveSlackChannelFacts(
    app,
    slackMessage,
    destination.channelId,
  );
  const visibility = threadVisibilityFromSlackChannelType(
    channelFacts.channelType,
  );
  const source = createSlackSource({
    channelId: destination.channelId,
    messageTs: raw?.messageTs,
    teamId: destination.teamId,
    threadTs,
    visibility:
      (await resolveDestinationVisibility(app, {
        destination,
        visibility,
      })) ?? "private",
  });
  const slackThreadDestination = {
    ...destination,
    ...(threadTs ? { threadTs } : undefined),
  };
  const actor = await slackActor(app, context, destination.teamId, authorId);

  return {
    actor,
    actorIdentityId: message.input.authorIdentityId,
    ...(slackMessage.author.isBot === true ? { authorIsBot: true } : undefined),
    destination: slackThreadDestination,
    destinationKey: exactDestinationKey(slackThreadDestination),
    slackChannel: {
      ...(channelFacts.name ? { name: channelFacts.name } : undefined),
      ...(visibility ? { visibility } : undefined),
      ...(channelFacts.channelType
        ? { channelType: channelFacts.channelType }
        : undefined),
      ...(channelFacts.topic ? { topic: channelFacts.topic } : undefined),
      ...(channelFacts.description
        ? { description: channelFacts.description }
        : undefined),
      ...(context.slackBotUserId
        ? { botUserId: context.slackBotUserId }
        : undefined),
    },
    ...((saved.route === "mention" || context.slackReceipt) &&
    !slackMessage.author.isMe &&
    raw?.messageTs
      ? { slackReceipt: true }
      : undefined),
    ...(slackMessage.attachments.length
      ? { slackFiles: slackMessage.attachments.map(slackFile) }
      : undefined),
    ...(saved.sealedActionToken
      ? { slackActionToken: saved.sealedActionToken }
      : undefined),
    visibleMessage: slackVisibleMessage(slackMessage, {
      actor,
      authorIdentityId: message.input.authorIdentityId,
      explicitMention: isExplicitSlackMention(saved.route, slackMessage),
      reviewItemChange: message.input.reviewItemChange,
      text,
      trusted: saved.authorTrusted === true,
    }),
    compat__slackText: slackDisplayText(saved.message.raw, message.input.text),
    source,
    text,
  };
}

function slackFile({
  type,
  url,
  name,
  mimeType,
  size,
  width,
  height,
  fetchMetadata,
}: Message["attachments"][number]): SlackFile {
  return {
    type,
    ...(url ? { url } : undefined),
    ...(name ? { name } : undefined),
    ...(mimeType ? { mimeType } : undefined),
    ...(size !== undefined ? { size } : undefined),
    ...(width !== undefined ? { width } : undefined),
    ...(height !== undefined ? { height } : undefined),
    ...(fetchMetadata ? { fetchMetadata } : undefined),
  };
}

function slackInputText(
  message: Message,
  { botUserName, slackBotUserId }: IngressContext,
): string {
  const content = parseContent(message);
  return replaceTopLevelText(
    content,
    stripLeadingBotMention(stripLeadingSteeringOverride(content.topLevelText), {
      botUserId: slackBotUserId,
      botUserName,
      stripLeadingSlackMentionToken: Boolean(message.isMention),
    }),
  );
}

async function slackActor(
  app: Pick<AppContext, "config" | "plugins" | "slackUsers" | "sql" | "state">,
  { engine }: IngressContext,
  teamId: string,
  userId: string,
): Promise<SlackActor> {
  const profile = await lookupSlackUser(app, teamId, userId);
  const actor = createSlackActor(teamId, userId, profile);
  if (profile) {
    await resolveActorIdentityId(
      app,
      engine.executor,
      createSlackActor(teamId, userId, {
        fullName: profile.fullName,
        userName: profile.userName,
      }),
    );
    await saveSlackActorAvatar(app, actor);
  }
  return actor;
}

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
  { threadStore }: IngressContext,
): Promise<InputFacts> {
  const metadata = legacyWebMailboxMetadataSchema.parse(message.input.metadata);
  const storedAttachments = readMessageAttachments(message.input.attachments);
  const actor: WebActor = {
    platform: "web",
    userId: metadata.authorUserId,
    email: metadata.authorEmail,
    ...(metadata.authorFullName
      ? { fullName: metadata.authorFullName }
      : undefined),
    ...(metadata.authorUserName
      ? { userName: metadata.authorUserName }
      : undefined),
  };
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
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  message: InboundMessage,
  { threadStore }: Pick<IngressContext, "threadStore">,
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
    import("@/chat/events/notification"),
    import("@/chat/child-agents/sender-actors"),
    import("./event-message"),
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
  app: Pick<AppContext, "state">,
  message: InboundMessage,
  { threadStore }: IngressContext,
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
  app: Pick<AppContext, "sql" | "state">,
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
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  message: InboundMessage,
  context: IngressContext,
): Promise<InputFacts> {
  switch (message.source) {
    case "slack":
      return await slackFacts(app, message, context);
    case "web":
      return await webFacts(message, context);
    case "event":
      return await eventFacts(app, message, context);
    case "plugin":
      return await dispatchFacts(app, message, context);
    case "internal":
      return await parentMessageFacts(app, message);
    default:
      throw new Error(`Core has no input for ${message.source} messages`);
  }
}

async function answerInput(
  app: Pick<AppContext, "plugins" | "sql">,
  message: InboundMessage,
) {
  const record = message.input.reviewItemChange;
  if (!record) return undefined;
  const { loadInboxItemInput } = await import("@/inbox/prompt-input");
  return await loadInboxItemInput(app, record);
}

async function coreInput(
  app: Pick<AppContext, "plugins" | "sql" | "state">,
  message: InboundMessage,
  facts: InputFacts,
) {
  const [answer, inputMessage] = await Promise.all([
    answerInput(app, message),
    withMessageAuthor(app, app.sql, {
      threadId: message.threadId,
      message: inputMessageOf({
        messageId: facts.messageId,
        facts,
        source: facts.source,
        visible: facts.visibleMessage,
      }),
      nowMs: message.createdAtMs,
    }),
  ]);
  return {
    threadId: message.threadId,
    actorIdentityId: facts.actorIdentityId ?? null,
    requesterIdentityId: inputRequesterIdentityId(facts) ?? null,
    groupKey: facts.actorIdentityId
      ? turnGroupKey(facts.actorIdentityId, facts.source, facts.groupPartition)
      : `input:${message.inboundMessageId}`,
    payload: turnInputPayloadSchema.parse({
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
      ...(facts.compat__slackText !== undefined
        ? { compat__slackText: facts.compat__slackText }
        : undefined),
      ...(answer
        ? {
            runtimeInput: {
              text: answer.text,
              ...(answer.requestText
                ? { requestText: answer.requestText }
                : undefined),
            },
          }
        : undefined),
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

export async function appendCoreInboundMessage(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  message: InboundMessage,
  deps: CoreIngressDeps,
): Promise<AppendInboundMessageResult> {
  const { config } = app;
  const engine = createEngineContext(app);
  const facts = await inputFacts(app, message, {
    ...deps,
    botUserName: config.bot.slackUserName,
    engine,
  });
  const answer = await answerProviderDefaultConfig(app, message, facts);
  if (answer !== "none") {
    await joinSlackThreads(app.state, [{ source: facts.source }]);
  }
  const duplicate =
    answer === "duplicate" ||
    (answer === "none" &&
      (await appendAcceptedInput(
        engine,
        await coreInput(app, message, facts),
        showsWorkingWhenAccepted(message.source),
      )));
  return {
    status: duplicate ? "duplicate" : "appended",
    answered: answer !== "none",
  };
}

async function writeShowingWork<I extends { threadId: string }, R>(
  engine: ReturnType<typeof createEngineContext>,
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
  engine: ReturnType<typeof createEngineContext>,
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
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  message: InboundMessage,
  deps: CoreIngressDeps,
): Promise<AppendInboundMessageResult | { status: "active" }> {
  const engine = createEngineContext(app);
  const facts = await inputFacts(app, message, {
    ...deps,
    botUserName: app.config.bot.slackUserName,
    engine,
  });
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
  return {
    status: written === "written" ? "appended" : "duplicate",
    answered: false,
  };
}

export async function appendCoreInboundMessages(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  messages: readonly InboundMessage[],
  deps: CoreIngressDeps,
): Promise<void> {
  const last = messages.at(-1);
  if (!last) return;
  const engine = createEngineContext(app);
  const inputs: Awaited<ReturnType<typeof coreInput>>[] = [];
  for (const message of messages) {
    // oxlint-disable-next-line no-await-in-loop -- Read facts in arrival order.
    const facts = await inputFacts(app, message, {
      ...deps,
      botUserName: app.config.bot.slackUserName,
      engine,
    });
    // oxlint-disable-next-line no-await-in-loop -- Build inputs in arrival order.
    inputs.push(await coreInput(app, message, facts));
  }
  await engine.executor.transaction(async () => {
    for (const input of inputs) {
      // oxlint-disable-next-line no-await-in-loop -- Write inputs in arrival order.
      await writeSavedInput(engine, input);
    }
  });
  await wakeForInput(engine, {
    threadId: last.threadId,
    idempotencyKey: last.inboundMessageId,
  });
}

export async function writeCoreParentMessage(
  app: Pick<AppContext, "plugins" | "sql" | "state">,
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
  app: Pick<AppContext, "sql" | "state" | "stores">,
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
    import("./event-message"),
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
  app: Pick<AppContext, "plugins" | "sql" | "state" | "stores">,
  message: InboundMessage,
  sender: AgentInputSender,
): Promise<void> {
  await writeSavedInput(
    { executor: app.sql },
    await coreInput(app, message, await agentInputFacts(app, message, sender)),
  );
}

export async function appendCoreAgentInput(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "sql" | "state" | "stores"
  >,
  message: InboundMessage,
  sender: AgentInputSender,
): Promise<void> {
  const engine = createEngineContext(app);
  const input = await coreInput(
    app,
    message,
    await agentInputFacts(app, message, sender),
  );
  await writeSavedInput(engine, input);
  await wakeForInput(engine, input);
}

export async function wakeCoreInput(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  message: Pick<InboundMessage, "threadId" | "inboundMessageId">,
): Promise<void> {
  await wakeForInput(createEngineContext(app), {
    threadId: message.threadId,
    idempotencyKey: message.inboundMessageId,
  });
}

export function coreTurnInbox(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "sql" | "state" | "stores"
  >,
): ChildTurnInbox {
  return {
    write: async (message) => await writeCoreParentMessage(app, message),
    wake: async (message) => await wakeCoreInput(app, message),
  };
}
