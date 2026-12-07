// The ingress of the core Turn engine. When `JUNIOR_TURN_ENGINE` is `core`,
// main's mailbox send calls this instead of writing the mailbox: it maps the
// mailbox message to a core input and schedules it. So each Source that
// sends through the mailbox reaches core with no change of its own.
import { answerProviderDefaultConfig } from "./provider-default-config";
import { joinSlackThreads } from "./slack-activity";
import type { AppContext } from "@/app/context-types";
import {
  createEventSource,
  createSlackSource,
  createWebSource,
  exactDestinationKey,
  type Actor,
  type Destination,
  type Source,
} from "@sentry/junior-plugin-api";
import { createHash } from "node:crypto";
import { Message } from "chat";
import { createSlackActor, type SlackActor, type WebActor } from "@/chat/actor";
import { readMessageAttachments } from "@/chat/attachments/input";
import {
  getDispatchIdForConversation,
  getDispatchRecord,
} from "@/chat/agent-dispatch/store";
import {
  readParentMessage,
  type ParentMessage,
} from "@/chat/child-agents/parent-message-input";
import { readAgentConfig } from "@/chat/conversations/agent-config";
import { resolveDestinationVisibility } from "@/chat/conversations/destination-visibility";
import { assertConversationTakesDestination } from "@/chat/conversations/destination-rule";
import {
  deliversToLocation,
  isTopLevel,
  showsWorkingWhenAccepted,
  steersOnlyOwnTurn,
  turnBehavior,
} from "@/chat/conversations/kind-behavior";
import type { ConversationStore } from "@/chat/conversations/store";
import { legacyWebMailboxMetadataSchema } from "@/chat/conversations/web-mailbox";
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
import { stripLeadingBotMention } from "@/chat/runtime/thread-context";
import { saveSlackActorAvatar } from "@/chat/slack/avatar";
import { readSlackRawMessageContext } from "@/chat/slack/context";
import { conversationVisibilityFromSlackChannelType } from "@/chat/slack/conversation-context";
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
} from "@/chat/task-execution/state";
import { readInboundMessageSender } from "@/chat/task-execution/message-sender";
import { parseSlackMetadata } from "@/chat/task-execution/slack-metadata";
import type { TurnDestination } from "@/db/schema/turn-inbox";
import type { EngineContext } from "@/core/engine-context";
import { TURN_SCOPED_PAYLOAD_FIELD } from "@/core/turn/inbox";
import { wakeForInput } from "@/core/turn/schedule";
import {
  compat__appendInput,
  compat__writeExclusiveInput,
  compat__writeInput,
} from "./compat__input-progress";
import {
  compat__isExplicitSlackMention,
  compat__slackMessageMeta,
  compat__webMessage,
} from "./compat__input-message";
import {
  compat__withMainSavedKeys,
  compat__writeUnlessMainSaved,
} from "./compat__main-dedupe";
import { createEngineContext } from "./engine-context";
import { turnGroupKey } from "./group-key";
import { keepFilesOfDuplicateInput } from "./input-redelivery";
import {
  turnInputPayloadSchema,
  type SlackFile,
  type TurnInputPayload,
} from "./input-payload";

/** Who sent a mailbox message, where from, and where its answer goes. */
type InputFacts = {
  actor: Actor;
  /** Undefined when the message names no Identity of its own. */
  actorIdentityId: string | undefined;
  authorIsBot?: true | undefined;
  credentialSubject?: CredentialSubject | undefined;
  destination: TurnDestination | null;
  /** `exactDestinationKey` of `destination`. */
  destinationKey: string | null;
  answerDestinations?: TurnInputPayload["answerDestinations"];
  automationSkill?: TurnInputPayload["automationSkill"];
  replyAttribution?: TurnInputPayload["replyAttribution"];
  slackChannel?: TurnInputPayload["slackChannel"];
  slackFiles?: TurnInputPayload["slackFiles"];
  storedAttachments?: TurnInputPayload["storedAttachments"];
  slackReceipt?: true | undefined;
  slackActionToken?: string | undefined;
  watch?: { creator: WatchCreator; task: EventTaskFacts } | undefined;
  eventTask?: TurnInputPayload["eventTask"];
  /** Splits the group of the Actor Identity and Source kind further. */
  groupPartition?: string | undefined;
  parentMessage?: TurnInputPayload["parentMessage"];
  agentUpdate?: TurnInputPayload["agentUpdate"];
  compat__messageMeta?: TurnInputPayload["compat__messageMeta"];
  compat__heldMessageMeta?: TurnInputPayload["compat__heldMessageMeta"];
  compat__messageId?: TurnInputPayload["compat__messageId"];
  compat__slackText?: TurnInputPayload["compat__slackText"];
  source: Source;
  text: string;
};

/** What ingress needs from the host to append a mailbox message. */
export type CoreIngressDeps = {
  conversationStore: ConversationStore;
  /** The bot's Slack user id, when the Slack webhook knows it. */
  slackBotUserId?: string | undefined;
  /** Set when a thread message with no mention got the processing reaction. */
  slackReceipt?: true;
};

type IngressContext = CoreIngressDeps & {
  botUserName: string;
  engine: EngineContext;
};

// As main's Slack Turn, look up the channel and the author's profile, and
// strip the leading bot mention. The Turn's step saves the channel facts on
// the Conversation, so intake takes no Conversation lock.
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
  // As main's mailbox (chat/task-execution/state.ts:1359): a thread of
  // another workspace's channel is rejected before it is stored, so Slack
  // retries it, instead of failing each Turn.
  assertConversationTakesDestination(
    await app.stores.conversations.get({
      conversationId: message.conversationId,
    }),
    destination,
  );
  // The Slack message as ingress saved it, with the event's raw fields.
  const saved = parseSlackMetadata(metadata);
  if (!saved) throw new Error("Slack input has invalid metadata");
  const slackMessage = Message.fromJSON(saved.message);
  const text = slackInputText(slackMessage, context);
  const raw = readSlackRawMessageContext(saved.message);
  // A top-level message starts its own thread, so its ts is the thread.
  const threadTs = raw?.threadTs ?? raw?.messageTs;
  const channelFacts = await resolveSlackChannelFacts(
    app,
    slackMessage,
    destination.channelId,
  );
  // Only the live Slack signal refreshes the shared Destination's visibility.
  const visibility = conversationVisibilityFromSlackChannelType(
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
  const threadDestination = {
    ...destination,
    ...(threadTs ? { threadTs } : undefined),
  };
  const actor = await slackActor(app, context, destination.teamId, authorId);

  return {
    actor,
    actorIdentityId: message.input.authorIdentityId,
    ...(slackMessage.author.isBot === true ? { authorIsBot: true } : undefined),
    destination: threadDestination,
    destinationKey: exactDestinationKey(threadDestination),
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
    // The rule of main's `startProcessingReaction`, which ingress ran.
    ...((saved.route === "mention" || context.slackReceipt) &&
    !slackMessage.author.isMe &&
    raw?.messageTs
      ? { slackReceipt: true }
      : undefined),
    ...(slackMessage.attachments.length
      ? { slackFiles: slackMessage.attachments.map(slackFile) }
      : undefined),
    // The ciphertext that ingress sealed for this message, which is this
    // input: its idempotency key is the message's mailbox id.
    ...(saved.sealedActionToken
      ? { slackActionToken: saved.sealedActionToken }
      : undefined),
    compat__messageMeta: compat__slackMessageMeta(slackMessage, {
      actor,
      explicitMention: compat__isExplicitSlackMention(
        saved.route,
        slackMessage,
      ),
      reviewItemChange: message.input.reviewItemChange,
      text,
      trusted: saved.authorTrusted === true,
    }),
    // From the raw event and the SDK text, as main's pending messages.
    compat__slackText: slackDisplayText(saved.message.raw, message.input.text),
    source,
    text,
  };
}

// The fields of a Slack file that main's worker reads, with no bytes or
// fetcher. The step downloads it as main's worker does.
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

// Main's Turn text: the top-level text with no steering override or leading
// bot mention, then the attachments' text.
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

// As main's Slack worker does, look the author up once and save the profile
// names on the Identity that ingress resolved. A failed lookup leaves the
// actor with ids only.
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

// Main's rule: a web Source takes its Conversation's privacy, and a child
// with no stored privacy is private, because its parent's task can carry the
// root's private content.
async function webVisibility(
  conversationStore: ConversationStore,
  conversationId: string,
): Promise<"private" | "public"> {
  const conversation = await conversationStore.get({ conversationId });
  const visibility =
    !conversation || isTopLevel(conversation)
      ? conversation?.visibility
      : (conversation.visibility ?? "private");
  return visibility === "private" ? "private" : "public";
}

async function webFacts(
  message: InboundMessage,
  { conversationStore }: IngressContext,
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
  const visible = compat__webMessage(message, actor);
  return {
    actor,
    compat__messageId: visible.id,
    compat__messageMeta: visible.meta,
    actorIdentityId: message.input.authorIdentityId,
    // The dashboard reads the answer from the Conversation history.
    destination: null,
    destinationKey: null,
    source: createWebSource(
      message.conversationId,
      await webVisibility(conversationStore, message.conversationId),
    ),
    ...(storedAttachments.length ? { storedAttachments } : undefined),
    text: message.input.text,
  };
}

// Main posts an Event Turn's text to the Conversation's Location when the
// Turn delivers there, and a gated Turn's `reply` there, and reads the
// Location when its worker runs. Core reads it when the Event arrives.
async function eventDestinations(
  conversationStore: ConversationStore,
  conversationId: string,
): Promise<{
  destination: Destination | null;
  answerDestinations?: InputFacts["answerDestinations"];
}> {
  const conversation = await conversationStore.get({ conversationId });
  if (!conversation) return { destination: null };
  const { location } = conversation;
  const behavior = turnBehavior({
    kind: conversation.kind,
    hasParent: !isTopLevel(conversation),
    personInput: false,
  });
  const place: Destination | undefined =
    location?.provider === "slack"
      ? {
          platform: "slack",
          teamId: location.teamId,
          channelId: location.channelId,
          ...(location.threadTs ? { threadTs: location.threadTs } : undefined),
        }
      : undefined;
  return {
    destination:
      place && deliversToLocation(behavior, conversation) ? place : null,
    ...(behavior.gated
      ? { answerDestinations: keyedDestinations(place ? [place] : []) }
      : undefined),
  };
}

// Each place once, in order, so a `reply` posts to a thread once.
function keyedDestinations(destinations: Destination[]) {
  const seen = new Set<string>();
  return destinations.flatMap((destination) => {
    const key = exactDestinationKey(destination);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ destination, key }];
  });
}

function withDestinationKey(destination: Destination | null) {
  return {
    destination,
    destinationKey: destination ? exactDestinationKey(destination) : null,
  };
}

// A timer Watch's Event carries its creator's subject. The Event and child
// agent code imports the mailbox store, which imports this file, so it loads
// here. As main's worker, a child's reply or message runs as the Actor and
// Identity of the child Turn that sent it. Events of two author ids never
// share a Turn, so agent messages and Watch Events stay apart.
async function eventFacts(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  message: InboundMessage,
  { conversationStore }: Pick<IngressContext, "conversationStore">,
): Promise<InputFacts> {
  const { metadata } = message.input;
  if (!isEventMailboxMetadata(metadata)) {
    throw new Error("Event input has invalid metadata");
  }
  const [
    { readEventTaskFacts, timerWatchCredentialSubject },
    { childInputActor },
    { compat__eventMessageMeta, compat__heldEventMessageMeta },
  ] = await Promise.all([
    import("@/chat/events/notification"),
    import("@/chat/child-agents/sender-actors"),
    import("./compat__event-message"),
  ]);
  const creator = watchCreatorSchema.safeParse(metadata.watchCreator).data;
  const saved = readEventTaskFacts(message);
  const task = saved?.facts;
  const [{ destination, answerDestinations }, childActor] = await Promise.all([
    eventDestinations(conversationStore, message.conversationId),
    childInputActor(app, message),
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
    groupPartition: message.input.authorId,
    credentialSubject: timerWatchCredentialSubject(
      app,
      message.conversationId,
      [message],
    ),
    ...withDestinationKey(destination),
    ...(answerDestinations ? { answerDestinations } : undefined),
    source: createEventSource(metadata.event),
    text: message.input.text,
    compat__messageMeta: compat__eventMessageMeta(message),
    compat__heldMessageMeta: compat__heldEventMessageMeta(message),
    ...(creator && task ? { watch: { creator, task } } : undefined),
    ...(saved
      ? { eventTask: { watchId: saved.watchId, facts: saved.facts } }
      : undefined),
  };
}

// A dispatch message only names its dispatch, and the dispatch record has
// the request. Main never posts a gated Turn's text, only its `reply`, so a
// gated run's input gets no Destination. Its `reply` goes to each outcome,
// or to the dispatch's Destination for a record from before outcomes.
async function dispatchFacts(
  app: Pick<AppContext, "state">,
  message: InboundMessage,
  { conversationStore }: IngressContext,
): Promise<InputFacts> {
  const dispatchId = getDispatchIdForConversation(message.conversationId);
  const [dispatch, conversation] = await Promise.all([
    dispatchId ? getDispatchRecord(app, dispatchId) : undefined,
    conversationStore.get({ conversationId: message.conversationId }),
  ]);
  if (!dispatch) {
    throw new Error(`No dispatch for ${message.conversationId}`);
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
    source: dispatch.source,
    text: dispatch.input,
  };
}

// As main's child worker, a parent message runs as the Actor of the parent's
// Turn, with its Identity and credentials, and never shares a Turn with one
// that acts as another Actor or with other credentials. Its Source names the
// parent that sent it, for placement's stored-parent check.
async function parentMessageFacts(
  app: Pick<AppContext, "sql" | "state">,
  message: InboundMessage,
): Promise<InputFacts> {
  const parentMessage = readParentMessage(message);
  if (!parentMessage) {
    throw new Error("Internal input is not a parent message");
  }
  const config = await readAgentConfig(app, message.conversationId);
  return {
    actor: parentMessage.actor,
    actorIdentityId: await resolveActorIdentityId(
      app,
      app.sql,
      parentMessage.actor,
    ),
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
    source: {
      kind: "parent_message",
      parentConversationId: parentMessage.parentConversationId,
    },
    text: message.input.text,
  };
}

function parentMessagePartition({
  actor,
  credentialContext,
}: ParentMessage): string {
  return createHash("sha256")
    .update(JSON.stringify([actor, credentialContext ?? null]))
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

// As in main, a message that records an answer goes to the model as its
// Inbox item tag, and its text stays for the transcript. The mailbox store
// imports this file, so the prompt code loads only when an answer comes.
async function answerInput(
  app: Pick<AppContext, "plugins" | "sql">,
  message: InboundMessage,
) {
  const record = message.input.reviewItemChange;
  if (!record) return undefined;
  const { loadInboxItemInput } = await import("@/inbox/prompt-input");
  return await loadInboxItemInput(app, record);
}

// The core input of a mailbox message with these facts.
async function coreInput(
  app: Pick<AppContext, "plugins" | "sql">,
  message: InboundMessage,
  facts: InputFacts,
) {
  const answer = await answerInput(app, message);
  return {
    conversationId: message.conversationId,
    actorIdentityId: facts.actorIdentityId ?? null,
    // As main, input with no author Identity joins no other input's Turn
    // (chat/task-execution/attempt-selection.ts:hasSameOwner).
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
      ...(facts.compat__messageMeta
        ? { compat__messageMeta: facts.compat__messageMeta }
        : undefined),
      ...(facts.compat__heldMessageMeta
        ? { compat__heldMessageMeta: facts.compat__heldMessageMeta }
        : undefined),
      ...(facts.compat__messageId
        ? { compat__messageId: facts.compat__messageId }
        : undefined),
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
    // Main's mailbox carries the Sentry headers; core's tracer reads `trace`.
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

/**
 * Appends a mailbox message as a core input that waits for placement. The
 * message id is the idempotency key, so a redelivery writes nothing and is
 * a `duplicate`. The placement rules apply a stop and the Event batching
 * window. Call it outside a transaction, as `appendInput` requires.
 */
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
    botUserName: config.bot.userName,
    engine,
  });
  const answer = await answerProviderDefaultConfig(app, message, facts);
  // No Turn starts to join the thread, so join it here, as main's Slack
  // work does before it answers (chat/providers/slack/runtime.ts:766). A
  // redelivery joins again.
  if (answer !== "none") {
    await joinSlackThreads(app.state, [{ source: facts.source }]);
  }
  const duplicate =
    answer === "duplicate" ||
    (answer === "none" &&
      (await appendAcceptedInput(
        app,
        engine,
        await coreInput(app, message, facts),
        showsWorkingWhenAccepted(message.source),
      )));
  // A redelivery titles too, in case the first delivery failed before it.
  return {
    status: duplicate ? "duplicate" : "appended",
    answered: answer !== "none",
  };
}

// Writes the input, and `working` in its commit when `showsWorking`, so a
// Turn that starts later sets the status after it. Returns whether the
// input was a duplicate, which sets nothing but can add its files.
async function appendAcceptedInput(
  app: Pick<AppContext, "sql" | "state">,
  engine: ReturnType<typeof createEngineContext>,
  input: Awaited<ReturnType<typeof coreInput>>,
  showsWorking: boolean,
): Promise<boolean> {
  const written = await compat__writeUnlessMainSaved(
    app,
    engine,
    input,
    showsWorking,
    async (i) => {
      if (!(await compat__writeInput(engine, i)).duplicate) return "written";
      await keepFilesOfDuplicateInput(engine, i);
      return "duplicate";
    },
  );
  await wakeForInput(engine, input);
  return written === "duplicate";
}

/**
 * Appends a mailbox message as a core input only when its Conversation has
 * no open work, as main's exclusive send refuses one while work is runnable
 * (chat/task-execution/state.ts:1352). An ACP prompt sends this way.
 */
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
    botUserName: app.config.bot.userName,
    engine,
  });
  const input = await coreInput(app, message, facts);
  const written = await compat__writeUnlessMainSaved(
    app,
    engine,
    input,
    showsWorkingWhenAccepted(message.source),
    (i) => compat__writeExclusiveInput(engine, i),
  );
  if (written === "active") return { status: "active" };
  await wakeForInput(engine, input);
  return {
    status: written === "written" ? "appended" : "duplicate",
    answered: false,
  };
}

/**
 * Appends mailbox messages of one Conversation as core inputs in one commit,
 * then wakes it once, so its placement sees them all, as main takes one
 * batch for one Turn. Call it outside a transaction.
 */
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
      botUserName: app.config.bot.userName,
      engine,
    });
    // oxlint-disable-next-line no-await-in-loop -- Build inputs in arrival order.
    inputs.push(await coreInput(app, message, facts));
  }
  await compat__withMainSavedKeys(
    app,
    last.conversationId,
    async (mainSaved, recordSaved) => {
      const saved = inputs.filter(
        (input) => !mainSaved.has(input.idempotencyKey),
      );
      await engine.executor.transaction(async () => {
        for (const input of saved) {
          // oxlint-disable-next-line no-await-in-loop -- Write inputs in arrival order.
          await compat__writeInput(engine, input);
        }
      });
      await recordSaved(saved.map((input) => input.idempotencyKey));
    },
  );
  await wakeForInput(engine, {
    conversationId: last.conversationId,
    idempotencyKey: last.inboundMessageId,
  });
}

/**
 * Writes a parent agent's task or message as a core input of its child, with
 * no wake, in the transaction of the caller, so the child and its task
 * commit together. Call `wakeCoreInput` after the commit.
 */
export async function writeCoreParentMessage(
  app: Pick<AppContext, "plugins" | "sql" | "state">,
  message: InboundMessage,
): Promise<void> {
  await compat__writeInput(
    { executor: app.sql },
    await coreInput(app, message, await parentMessageFacts(app, message)),
  );
}

/** The sending Turn's facts of an agent's input to another Conversation. */
export type AgentInputSender = {
  /**
   * The Actor of the child Turn that sent it, which the parent's Turn runs
   * as. Unset for a top-level agent's message: the Event system Actor.
   */
  childActor?: Actor | undefined;
  /** The Turn that sent it. */
  senderTurnId: string;
};

// The child and its Turn that sent an agent's input, and whether it reports
// its stop.
function agentUpdateOf(
  metadata: EventMailboxMetadata,
  senderTurnId: string,
): NonNullable<TurnInputPayload["agentUpdate"]> {
  return {
    senderConversationId: metadata.event.identifier,
    senderTurnId,
    ...(metadata.event.status === "stopped" ? { stopped: true } : undefined),
  };
}

// A child's update that main's mailbox sends names its sending Turn.
function mailboxSenderTurnId(message: InboundMessage): string {
  const sender = readInboundMessageSender(message);
  if (!sender) {
    throw new Error("A child's mailbox input has no sending Turn");
  }
  return sender.turnId;
}

// As main's worker, a child's reply or message runs as the Actor and Identity
// of the child Turn that sent it. Core reads that from the sending Turn, so
// it does not check the input's metadata again as `eventFacts` does.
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
    { compat__heldEventMessageMeta },
  ] = await Promise.all([
    eventDestinations(app.stores.conversations, message.conversationId),
    import("./compat__event-message"),
  ]);
  return {
    actor: childActor ?? EVENT_SYSTEM_ACTOR,
    ...(childActor
      ? { agentUpdate: agentUpdateOf(metadata, senderTurnId) }
      : undefined),
    actorIdentityId: childActor
      ? await resolveActorIdentityId(app, app.sql, childActor)
      : (message.input.authorIdentityId ?? SYSTEM_IDENTITY_ID),
    groupPartition: message.input.authorId,
    ...withDestinationKey(destination),
    ...(answerDestinations ? { answerDestinations } : undefined),
    source: createEventSource(metadata.event),
    text: message.input.text,
    compat__heldMessageMeta: compat__heldEventMessageMeta(message),
  };
}

/**
 * Writes an agent's input to another Conversation, such as a child agent's
 * update to its parent, as a core input with no wake, in the transaction of
 * the caller. Call `wakeCoreInput` after the commit.
 */
export async function writeCoreAgentInput(
  app: Pick<AppContext, "plugins" | "sql" | "state" | "stores">,
  message: InboundMessage,
  sender: AgentInputSender,
): Promise<void> {
  await compat__writeInput(
    { executor: app.sql },
    await coreInput(app, message, await agentInputFacts(app, message, sender)),
  );
}

/**
 * Appends an agent's message to another Conversation as a core input and
 * wakes it, as main delivers the message at once. Placement holds it while
 * the target is stopped or at its automated-turn limit. Call it outside a
 * transaction, as `appendInput` requires.
 */
export async function appendCoreAgentInput(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "sql" | "state" | "stores"
  >,
  message: InboundMessage,
  sender: AgentInputSender,
): Promise<void> {
  await compat__appendInput(
    createEngineContext(app),
    await coreInput(app, message, await agentInputFacts(app, message, sender)),
  );
}

/** Wakes the Conversation of an input that this file wrote with no wake. */
export async function wakeCoreInput(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  message: Pick<InboundMessage, "conversationId" | "inboundMessageId">,
): Promise<void> {
  await wakeForInput(createEngineContext(app), {
    conversationId: message.conversationId,
    idempotencyKey: message.inboundMessageId,
  });
}
