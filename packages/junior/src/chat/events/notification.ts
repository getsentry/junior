import type { AppContext } from "@/app/context-types";
import type { ObjectType } from "@sentry/junior-plugin-api";
import {
  eventTaskFactsSchema,
  type EventTaskFacts,
} from "@/chat/events/watch-creator";
import { enqueueAutomatedInput } from "@/chat/conversations/session-stop";
import {
  renderTaskBatchInput,
  renderTaskInput,
  type EventDoneBy,
  type TaskBatchEvent,
} from "@/chat/task-input";
import type {
  ConversationMessageEvent,
  ConversationMessageMeta,
} from "@/chat/state/conversation";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import type { RuntimeInstructionInput } from "@/chat/agent/types";
import type {
  AppendAndEnqueueInboundMessageResult,
  InboundMessage,
} from "@/chat/task-execution/store";
import type { StateAdapter } from "chat";
import type { Watch } from "@/chat/events/store";
import { eventGuidance } from "@/chat/events/catalog";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { EVENT_AUTHOR_ID, eventBotAuthorId } from "@/chat/events/actor";
import type { Actor } from "@/chat/actor";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import { readActorIdentity } from "@/chat/plugins/viewer";
import { eventAuthorText, type AuthorTrust } from "@/chat/identities/trust";
import {
  credentialSubjectSchema,
  type CredentialSubject,
} from "@/chat/credentials/context";
import { verifyTimerWatchCredentialSubject } from "@/chat/credentials/subject";
import { addConversationNote } from "@/chat/conversations/notes";
import { eventInboundMessageId } from "@/chat/events/inbound-message-id";
import {
  isEventMailboxMetadata,
  type EventMailboxMetadata,
} from "@/chat/events/mailbox-metadata";

export const EVENT_WAIT_MS = 30_000;

export interface EventNotification {
  objectType?: ObjectType;
  eventKey: string;
  eventType: string;
  occurredAtMs: number;
  namespace: string;
  identifier: string;
  terminal?: boolean;
  trustedSummary: string;
  data?: Record<string, unknown>;
  untrustedText?: string;
}

/**
 * Collect the task facts for one subscribed Event.
 *
 * Keep this short: facts the model cannot reconstruct, plus a one-line handling
 * contract. Stable delivery rules live in runtime and docs, not this prompt.
 */
export function eventTaskFacts(
  app: Pick<AppContext, "config" | "plugins">,
  subscription: Pick<Watch, "guidance" | "intent" | "label" | "resourceType">,
  event: Pick<
    EventNotification,
    "namespace" | "eventType" | "trustedSummary" | "data" | "untrustedText"
  >,
  /** Mentions resolved from the Event people. */
  people: readonly string[] = [],
  /** Resolved person who did what the Event describes. */
  doneBy?: EventDoneBy,
  /** Core's decision for the Event author. */
  author: AuthorTrust = { status: "system" },
): EventTaskFacts {
  // Plugin guidance for the event applies to every Watch. Watch guidance comes from
  // the tool that created this Watch and applies only here.
  const guidance = [
    eventGuidance(buildEventCatalog(app), event.namespace, event.eventType),
    subscription.guidance?.[event.eventType],
  ]
    .filter((text): text is string => Boolean(text?.trim()))
    .join(" ");
  const authorText = eventAuthorText(author);
  return {
    about: subscription.label,
    instructions: subscription.intent,
    ...(guidance ? { guidance } : undefined),
    ...(people.length > 0 ? { people: [...people] } : undefined),
    trustedSummary: event.trustedSummary,
    ...(event.data ? { verifiedDetails: event.data } : undefined),
    ...(authorText ? { authorText } : undefined),
    ...(event.untrustedText
      ? { externalText: event.untrustedText }
      : undefined),
    ...(doneBy ? { doneBy } : undefined),
  };
}

/**
 * Return the timer creator subject when every event in the batch carries a
 * valid subject for its own Watch and the same user.
 */
export function timerWatchCredentialSubject(
  app: Pick<AppContext, "config">,
  conversationId: string,
  messages: readonly InboundMessage[],
): CredentialSubject | undefined {
  let shared: CredentialSubject | undefined;
  for (const message of messages) {
    const metadata = message.input.metadata;
    if (!isEventMailboxMetadata(metadata)) return undefined;
    const parsed = credentialSubjectSchema.safeParse(
      metadata.credentialSubject,
    );
    if (
      !parsed.success ||
      !metadata.event.subscriptionId ||
      !verifyTimerWatchCredentialSubject(app, {
        conversationId,
        subject: parsed.data,
        watchId: metadata.event.subscriptionId,
      }) ||
      (shared && shared.userId !== parsed.data.userId)
    ) {
      return undefined;
    }
    shared ??= parsed.data;
  }
  return shared;
}

/**
 * Read the saved Watch task facts from one Event mailbox entry. Entries
 * without a Watch or saved facts, such as child agent results and input queued
 * before facts were saved, return undefined and keep their own text.
 */
export function readEventTaskFacts(
  message: InboundMessage,
):
  | { facts: EventTaskFacts; metadata: EventMailboxMetadata; watchId: string }
  | undefined {
  const metadata = message.input.metadata;
  if (!isEventMailboxMetadata(metadata)) return undefined;
  const watchId = metadata.event.subscriptionId;
  if (!watchId) return undefined;
  const parsed = eventTaskFactsSchema.safeParse(metadata.task);
  return parsed.success ? { facts: parsed.data, metadata, watchId } : undefined;
}

/**
 * Write the agent inputs for an Event batch, one prompt content part each.
 *
 * One Event keeps its own text. Several Watch Events become one `<task>`
 * with one group per Watch, so shared instructions appear once. Entries
 * without task facts, such as child agent results, keep their own text as
 * their own inputs after the task. `rendered` replaces the input of an entry
 * by inbound message id, such as a person change to an Inbox item.
 */
export function renderEventBatchInputs(
  messages: readonly InboundMessage[],
  rendered: ReadonlyMap<string, RuntimeInstructionInput> = new Map(),
): RuntimeInstructionInput[] {
  const groups = new Map<
    string,
    {
      about?: string;
      instructions: string;
      people: string[];
      events: TaskBatchEvent[];
    }
  >();
  const others: InboundMessage[] = [];
  for (const message of messages) {
    const saved = readEventTaskFacts(message);
    if (!saved) {
      others.push(message);
      continue;
    }
    const { facts, metadata, watchId } = saved;
    let group = groups.get(watchId);
    if (!group) {
      group = {
        about: facts.about,
        instructions: facts.instructions,
        people: [],
        events: [],
      };
      groups.set(watchId, group);
    }
    for (const person of facts.people ?? []) {
      if (!group.people.includes(person)) group.people.push(person);
    }
    group.events.push({
      eventType: metadata.event.eventType,
      guidance: facts.guidance,
      source: metadata.event.namespace,
      trustedSummary: facts.trustedSummary,
      verifiedDetails: facts.verifiedDetails,
      authorText: facts.authorText,
      externalText: facts.externalText,
      doneBy: facts.doneBy,
    });
  }

  const ownInputs = (entries: readonly InboundMessage[]) =>
    entries
      .map(
        (message): RuntimeInstructionInput =>
          rendered.get(message.inboundMessageId) ?? {
            kind: "runtime",
            text: message.input.text.trim(),
          },
      )
      .filter((input) => input.text);
  const taskCount = messages.length - others.length;
  if (taskCount < 2) {
    return ownInputs(messages);
  }
  return [
    {
      kind: "runtime",
      text: renderTaskBatchInput({ groups: [...groups.values()] }),
    },
    ...ownInputs(others),
  ];
}

/** Return the conversation message entry for one Event input. */
function messageEvent(message: InboundMessage): ConversationMessageEvent[] {
  const metadata = message.input.metadata;
  if (!isEventMailboxMetadata(metadata)) return [];
  const label = readEventTaskFacts(message)?.facts.about;
  return [
    {
      eventType: metadata.event.eventType,
      ...(label ? { label } : undefined),
      ...(metadata.event.objectType
        ? { objectType: metadata.event.objectType }
        : undefined),
      ...(metadata.event.trustedSummary
        ? { trustedSummary: metadata.event.trustedSummary }
        : undefined),
    },
  ];
}

/**
 * Return the saved Message fields for the Event inputs of one Turn.
 *
 * A person change to an Inbox item is not one of the Message's own Events:
 * its record goes to `reviewItemChanges`, and the dashboard shows it as a
 * change row. The Message's own Event is its first Watch Event, the
 * kind the task message counts, or else its first other input, such as an
 * agent result. `events` lists the Watch Events when several arrived. When
 * changes share the Message with one own Event, `events` lists that Event, so
 * a reader can tell it from a Message that only records changes.
 */
export function eventBatchMessageMeta(
  messages: readonly InboundMessage[],
): Pick<
  ConversationMessageMeta,
  | "eventIdentifier"
  | "eventNamespace"
  | "eventObjectType"
  | "eventStatus"
  | "eventType"
  | "eventWatchId"
  | "events"
  | "reviewItemChanges"
  | "trustedSummary"
> {
  const reviewItemChanges = messages.flatMap((message) =>
    message.input.reviewItemChange ? [message.input.reviewItemChange] : [],
  );
  const own = messages.filter((message) => !message.input.reviewItemChange);
  const watched = own.filter((message) => readEventTaskFacts(message));
  const primary = watched[0] ?? own[0];
  const metadata = (primary ?? messages[0])?.input.metadata;
  if (!isEventMailboxMetadata(metadata)) return {};
  const events =
    watched.length > 1
      ? watched.flatMap(messageEvent)
      : reviewItemChanges.length && primary
        ? messageEvent(primary)
        : [];
  return {
    eventType: metadata.event.eventType,
    eventNamespace: metadata.event.namespace,
    eventIdentifier: metadata.event.identifier,
    eventObjectType: metadata.event.objectType,
    ...(metadata.event.status
      ? { eventStatus: metadata.event.status }
      : undefined),
    ...(metadata.event.subscriptionId
      ? { eventWatchId: metadata.event.subscriptionId }
      : undefined),
    ...(metadata.event.trustedSummary
      ? { trustedSummary: metadata.event.trustedSummary }
      : undefined),
    ...(events.length ? { events } : undefined),
    ...(reviewItemChanges.length ? { reviewItemChanges } : undefined),
  };
}

// A linked trusted author writes the Event Message, like a Slack author. A
// listed bot has no Identity, so it gets only its own author id. Batching splits
// Messages whose authors differ. Other Events are written by the system.
function eventMessageAuthor(
  author: AuthorTrust | undefined,
): Pick<InboundMessage["input"], "authorId" | "authorIdentityId"> {
  if (author?.status !== "trusted") {
    return { authorId: EVENT_AUTHOR_ID, authorIdentityId: SYSTEM_IDENTITY_ID };
  }
  if (author.identityId) {
    return { authorId: EVENT_AUTHOR_ID, authorIdentityId: author.identityId };
  }
  // No system Identity either: with it, the bot's Message could join a
  // paused system Event Turn, whose owner has only that Identity.
  return { authorId: eventBotAuthorId(author.provider, author.handle) };
}

/** Build plain conversation mailbox input for one matched watch. */
export function createEventInboundMessage(input: {
  event: EventNotification;
  subscription: Pick<
    Watch,
    "conversationId" | "creator" | "credentialSubject" | "id"
  >;
  text: string;
  /** Facts behind `text`, used when several Events share one message. */
  task?: EventTaskFacts;
  /** Core's decision for the Event author. */
  author?: AuthorTrust;
  receivedAtMs?: number;
  /** What an agent update says happened. */
  status?: string;
}): InboundMessage {
  const metadata: EventMailboxMetadata = {
    kind: "event",
    ...(input.task ? { task: input.task } : undefined),
    ...(input.subscription.credentialSubject
      ? { credentialSubject: input.subscription.credentialSubject }
      : undefined),
    ...(input.subscription.creator
      ? { watchCreator: input.subscription.creator }
      : undefined),
    event: {
      eventKey: input.event.eventKey,
      eventType: input.event.eventType,
      namespace: input.event.namespace,
      identifier: input.event.identifier,
      subscriptionId: input.subscription.id,
      trustedSummary: input.event.trustedSummary,
      objectType: input.event.objectType,
      ...(input.status ? { status: input.status } : undefined),
    },
  };
  return {
    conversationId: input.subscription.conversationId,
    createdAtMs: input.event.occurredAtMs,
    inboundMessageId: eventInboundMessageId(
      input.subscription.id,
      input.event.eventKey,
    ),
    delivery: "defer",
    source: "event",
    receivedAtMs: input.receivedAtMs ?? Date.now(),
    input: {
      text: input.text,
      ...eventMessageAuthor(input.author),
      metadata,
    },
  };
}

/**
 * Deliver a Quiet Event as a Conversation note. It starts no Turn, so the
 * automated-turn limit does not apply. The next Turn sees the note as
 * runtime context. Core writes how to use it before the Event facts, so a
 * long summary that the note limit cuts never loses that rule.
 */
export async function addQuietEventNote(
  app: Pick<AppContext, "stores">,
  args: {
    event: EventNotification;
    subscription: Pick<Watch, "conversationId" | "id" | "label">;
  },
): Promise<void> {
  const { event, subscription } = args;
  await addConversationNote(app, {
    conversationId: subscription.conversationId,
    createdAtMs: event.occurredAtMs,
    key: `quiet_event:${subscription.id}:${event.eventKey}`,
    text: `A Watch received this Event quietly: it started no Turn, and nobody was told. Use it as current state. Do not tell people about it unless they ask or your work needs it. ${subscription.label}, ${event.eventType}: ${event.trustedSummary}`,
  });
}

/**
 * Write the Conversation note for input that a Conversation held. Like a
 * Quiet Event note, the rule comes first, so the note limit never cuts it.
 * Other input, such as a child result, points to its saved Message at `seq`.
 */
export function heldInputNoteText(
  message: InboundMessage,
  seq: number,
): string {
  const saved = readEventTaskFacts(message);
  const { metadata } = message.input;
  const facts = saved
    ? [
        saved.facts.about,
        `${saved.metadata.event.eventType}: ${saved.facts.trustedSummary ?? ""} ${saved.facts.instructions}`,
      ]
        .filter(Boolean)
        .join(", ")
    : `Read it in full with readConversationEvent seq ${seq}. ${(isEventMailboxMetadata(metadata) && metadata.event.trustedSummary) || message.input.text}`;
  return `This input was held, so it started no Turn, and nobody was told. Use it as current state. ${facts}`;
}

/**
 * Whether a trusted Event author is the same User as the Watch creator, on
 * any linked account (`linked-account`).
 */
async function authorIsCreator(
  app: Pick<AppContext, "sql" | "state">,
  creator: Actor | undefined,
  author: AuthorTrust | undefined,
): Promise<boolean> {
  if (!creator || author?.status !== "trusted" || !author.actor) return false;
  const [mine, theirs] = await Promise.all([
    readActorIdentity(app, creator),
    readActorIdentity(app, author.actor),
  ]);
  return Boolean(mine?.user && mine.user.id === theirs?.user?.id);
}

/**
 * Enqueue a event as normal conversation mailbox input.
 *
 * The watch only names the conversation. Destination stays on the conversation
 * and is applied when the worker runs. A stopped Conversation holds the Event.
 */
export async function enqueueEventNotification(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    /** Core's decision for the Event author. */
    author?: AuthorTrust;
    /** Resolved person who did what the Event describes. */
    doneBy?: EventDoneBy | undefined;
    event: EventNotification;
    /** Mentions resolved from the Event people. */
    people?: readonly string[] | undefined;
    queue: ConversationWorkQueue;
    subscription: Watch;
    state?: StateAdapter | undefined;
  },
): Promise<AppendAndEnqueueInboundMessageResult | { status: "held" }> {
  const task = {
    ...eventTaskFacts(
      app,
      args.subscription,
      args.event,
      args.people,
      args.doneBy,
      args.author,
    ),
    ...((await authorIsCreator(
      app,
      args.subscription.creator?.actor,
      args.author,
    ))
      ? { authorIsCreator: true as const }
      : undefined),
  };
  return await enqueueAutomatedInput(app, {
    message: createEventInboundMessage({
      author: args.author,
      event: args.event,
      subscription: {
        conversationId: args.subscription.conversationId,
        creator: args.subscription.creator,
        credentialSubject: args.subscription.credentialSubject,
        id: args.subscription.id,
      },
      task,
      text: renderTaskInput({
        ...task,
        event: args.event.eventType,
        source: args.event.namespace,
      }),
    }),
    queue: args.queue,
    queueDelayMs: EVENT_WAIT_MS,
    state: args.state ?? app.state,
  });
}
