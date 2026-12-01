// The ingress of the core Turn engine. When `JUNIOR_TURN_ENGINE` is `core`,
// main's mailbox send calls this instead of writing the mailbox: it maps the
// mailbox message to a core input and schedules it. So each Source that
// sends through the mailbox reaches core with no change of its own.
import {
  createEventSource,
  createSlackSource,
  createWebSource,
  type Actor,
  type Source,
} from "@sentry/junior-plugin-api";
import type { StateAdapter } from "chat";
import * as z from "zod";
import { createSlackActor } from "@/chat/actor";
import { getChatConfig } from "@/chat/config";
import { getConversationStore } from "@/chat/db";
import {
  getDispatchIdForConversation,
  getDispatchRecord,
} from "@/chat/agent-dispatch/store";
import {
  deliversToLocation,
  isTopLevel,
  turnBehavior,
} from "@/chat/conversations/kind-behavior";
import { legacyWebMailboxMetadataSchema } from "@/chat/conversations/web-mailbox";
import type { CredentialSubject } from "@/chat/credentials/context";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { isEventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import {
  watchCreatorSchema,
  type EventTaskFacts,
  type WatchCreator,
} from "@/chat/events/watch-creator";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import { readSlackRawMessageContext } from "@/chat/slack/context";
import {
  conversationVisibilityFromSlackChannelType,
  resolveSlackChannelTypeFromMessage,
} from "@/chat/slack/conversation-context";
import type {
  AppendInboundMessageResult,
  InboundMessage,
} from "@/chat/task-execution/state";
import type { TurnDestination } from "@/db/schema/turn-inbox";
import { appendInput } from "@/core/turn/schedule";
import { createEngineContext } from "./engine-context";
import { turnGroupKey } from "./group-key";
import { turnInputPayloadSchema } from "./input-payload";

/** Who sent a mailbox message, where from, and where its answer goes. */
type InputFacts = {
  actor: Actor;
  /** Undefined when the message names no Identity of its own. */
  actorIdentityId: string | undefined;
  authorIsBot?: true | undefined;
  credentialSubject?: CredentialSubject | undefined;
  destination: TurnDestination | null;
  watch?: { creator: WatchCreator; task: EventTaskFacts } | undefined;
  /** The Slack thread that a Slack message's Turn joins. */
  slackThreadId?: string | undefined;
  source: Source;
  text: string;
};

function slackFacts(message: InboundMessage): InputFacts {
  const { destination } = message;
  const { authorId, metadata } = message.input;
  if (destination?.platform !== "slack" || !authorId) {
    throw new Error("Slack input requires a Slack Destination and an author");
  }
  // The Slack message as ingress saved it, with the event's raw fields.
  const slackMessage = metadata?.["message"];
  const raw = readSlackRawMessageContext(slackMessage);
  // A top-level message starts its own thread, so its ts is the thread.
  const threadTs = raw?.threadTs ?? raw?.messageTs;
  return {
    actor: createSlackActor(destination.teamId, authorId, null),
    actorIdentityId: message.input.authorIdentityId,
    ...(slackAuthorIsBot(slackMessage) ? { authorIsBot: true } : undefined),
    destination: { ...destination, ...(threadTs ? { threadTs } : undefined) },
    slackThreadId: threadTs
      ? `slack:${destination.channelId}:${threadTs}`
      : undefined,
    source: createSlackSource({
      channelId: destination.channelId,
      messageTs: raw?.messageTs,
      teamId: destination.teamId,
      threadTs,
      visibility:
        conversationVisibilityFromSlackChannelType(
          resolveSlackChannelTypeFromMessage(slackMessage),
        ) ?? "private",
    }),
    text: message.input.text,
  };
}

// The Chat SDK's serialized message sets `author.isBot` from the event's
// `bot_id`. Main disables the sign-in for exactly `true`.
const slackAuthorSchema = z.object({
  author: z.object({ isBot: z.unknown() }),
});

function slackAuthorIsBot(slackMessage: unknown): boolean {
  return slackAuthorSchema.safeParse(slackMessage).data?.author.isBot === true;
}

// Main's rule: a web Source takes its Conversation's privacy, and a child
// with no stored privacy is private, because its parent's task can carry the
// root's private content.
async function webVisibility(
  conversationId: string,
): Promise<"private" | "public"> {
  const conversation = await getConversationStore().get({ conversationId });
  const visibility =
    !conversation || isTopLevel(conversation)
      ? conversation?.visibility
      : (conversation.visibility ?? "private");
  return visibility === "private" ? "private" : "public";
}

async function webFacts(message: InboundMessage): Promise<InputFacts> {
  const metadata = legacyWebMailboxMetadataSchema.parse(message.input.metadata);
  return {
    actor: {
      platform: "web",
      userId: metadata.authorUserId,
      email: metadata.authorEmail,
      ...(metadata.authorFullName
        ? { fullName: metadata.authorFullName }
        : undefined),
      ...(metadata.authorUserName
        ? { userName: metadata.authorUserName }
        : undefined),
    },
    actorIdentityId: message.input.authorIdentityId,
    // The dashboard reads the answer from the Conversation history.
    destination: null,
    source: createWebSource(
      message.conversationId,
      await webVisibility(message.conversationId),
    ),
    text: message.input.text,
  };
}

// Main posts an Event Turn's text to the Conversation's Location when the
// Turn delivers there, and reads the Location when its worker runs. Core
// reads it when the Event arrives.
async function eventReplyDestination(
  conversationId: string,
): Promise<TurnDestination | null> {
  const conversation = await getConversationStore().get({ conversationId });
  const location = conversation?.location;
  if (!conversation || location?.provider !== "slack") return null;
  const behavior = turnBehavior({
    kind: conversation.kind,
    hasParent: !isTopLevel(conversation),
    personInput: false,
  });
  if (!deliversToLocation(behavior, conversation)) return null;
  return {
    platform: "slack",
    teamId: location.teamId,
    channelId: location.channelId,
    ...(location.threadTs ? { threadTs: location.threadTs } : undefined),
  };
}

// A timer Watch's Event carries its creator's subject. The Event code
// imports the mailbox store, which imports this file, so it loads here.
async function eventFacts(message: InboundMessage): Promise<InputFacts> {
  const { metadata } = message.input;
  if (!isEventMailboxMetadata(metadata)) {
    throw new Error("Event input has invalid metadata");
  }
  const { readEventTaskFacts, timerWatchCredentialSubject } =
    await import("@/chat/events/notification");
  const creator = watchCreatorSchema.safeParse(metadata.watchCreator).data;
  const task = readEventTaskFacts(message)?.facts;
  return {
    actor: EVENT_SYSTEM_ACTOR,
    actorIdentityId: message.input.authorIdentityId ?? SYSTEM_IDENTITY_ID,
    credentialSubject: timerWatchCredentialSubject(message.conversationId, [
      message,
    ]),
    destination: await eventReplyDestination(message.conversationId),
    source: createEventSource(metadata.event),
    text: message.input.text,
    ...(creator && task ? { watch: { creator, task } } : undefined),
  };
}

// A dispatch message only names its dispatch, and the dispatch record has
// the request.
async function dispatchFacts(message: InboundMessage): Promise<InputFacts> {
  const dispatchId = getDispatchIdForConversation(message.conversationId);
  const dispatch = dispatchId && (await getDispatchRecord(dispatchId));
  if (!dispatch) {
    throw new Error(`No dispatch for ${message.conversationId}`);
  }
  return {
    actor: dispatch.actor,
    actorIdentityId: message.input.authorIdentityId ?? SYSTEM_IDENTITY_ID,
    credentialSubject: dispatch.credentialSubject,
    destination: dispatch.destination,
    source: dispatch.source,
    text: dispatch.input,
  };
}

async function inputFacts(message: InboundMessage): Promise<InputFacts> {
  switch (message.source) {
    case "slack":
      return slackFacts(message);
    case "web":
      return await webFacts(message);
    case "event":
      return await eventFacts(message);
    case "plugin":
      return await dispatchFacts(message);
    default:
      throw new Error(`Core has no input for ${message.source} messages`);
  }
}

// As in main, a message that records an answer goes to the model as its
// Inbox item tag, and its text stays for the transcript. The mailbox store
// imports this file, so the prompt code loads only when an answer comes.
async function answerInput(message: InboundMessage) {
  const record = message.input.reviewItemChange;
  if (!record) return undefined;
  const { loadInboxItemInput } =
    await import("@/chat/inbox-items/prompt-input");
  return await loadInboxItemInput(record);
}

/**
 * Appends a mailbox message as a core input that waits for placement. The
 * message id is the idempotency key, so a redelivery writes nothing and is
 * a `duplicate`. The placement rules apply a stop and the Event batching
 * window. Call it outside a transaction, as `appendInput` requires.
 */
export async function appendCoreInboundMessage(
  message: InboundMessage,
  state: StateAdapter | undefined,
): Promise<AppendInboundMessageResult> {
  const facts = await inputFacts(message);
  if (!facts.actorIdentityId) {
    throw new Error(`${message.source} input has no author Identity`);
  }
  const answer = await answerInput(message);
  const { duplicate } = await appendInput(
    createEngineContext(getChatConfig()),
    {
      conversationId: message.conversationId,
      actorIdentityId: facts.actorIdentityId,
      groupKey: turnGroupKey(facts.actorIdentityId, facts.source),
      payload: turnInputPayloadSchema.parse({
        text: facts.text,
        actor: facts.actor,
        ...(facts.credentialSubject
          ? { credentialSubject: facts.credentialSubject }
          : undefined),
        ...(facts.authorIsBot ? { authorIsBot: true } : undefined),
        ...(facts.watch ? { watch: facts.watch } : undefined),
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
      delivery: message.delivery,
      ...(message.traceContext
        ? { traceContext: message.traceContext }
        : undefined),
    },
  );
  // As main's Slack Turn does, join the thread, so a reply with no mention,
  // such as `stop`, reaches Junior. A redelivery joins again.
  if (facts.slackThreadId) {
    if (!state) throw new Error("Slack input needs the state adapter");
    await state.subscribe(facts.slackThreadId);
  }
  return { status: duplicate ? "duplicate" : "appended" };
}
