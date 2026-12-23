import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { ThreadsContext } from "@/threads/context";
import type { ObjectType } from "@sentry/junior-plugin-api";
import {
  eventTaskFactsSchema,
  type EventTaskFacts,
} from "@/chat/events/watch-creator";
import { enqueueAutomatedInput } from "@/threads/actions/session-stop";
import {
  renderTaskBatchInput,
  renderTaskInput,
  type EventDoneBy,
  type TaskBatchEvent,
} from "@/chat/task-input";
import type {
  ThreadMessageEvent,
  ThreadMessageMeta,
} from "@/threads/message-meta";
import type {
  InboundMessage,
  AppendInboundMessageResult,
} from "@/turn-steps/inbound-message";
import type { StateAdapter } from "chat";
import type { Watch } from "@/chat/events/store";
import { isVerifiedPerson } from "@/chat/identities/author-text";
import { eventGuidance } from "@/chat/events/catalog";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { EVENT_AUTHOR_ID, eventBotAuthorId } from "@/chat/events/actor";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import type { AuthorTrust } from "@/chat/author-trust";
import { eventAuthorText } from "@/chat/identities/trust";
import {
  credentialSubjectSchema,
  type CredentialSubject,
} from "@/chat/credentials/context";
import { verifyTimerWatchCredentialSubject } from "@/chat/credentials/subject";
import { addThreadNote } from "@/threads/notes";
import { eventInboundMessageId } from "@/chat/events/inbound-message-id";
import {
  isEventMailboxMetadata,
  type EventMailboxMetadata,
} from "@/chat/events/mailbox-metadata";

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

export function eventTaskFacts(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
  subscription: Pick<Watch, "guidance" | "intent" | "label" | "resourceType">,
  event: Pick<
    EventNotification,
    "namespace" | "eventType" | "trustedSummary" | "data" | "untrustedText"
  >,
  people: readonly string[] = [],
  doneBy?: EventDoneBy,
  author: AuthorTrust = { status: "system" },
): EventTaskFacts {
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

export function timerWatchCredentialSubject(
  app: Pick<BaseContext, "config">,
  threadId: string,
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
        threadId,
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

export type EventBatchEntry = {
  watchId: string;
  facts: EventTaskFacts;
  eventType: string;
  source: string;
};

export function renderEventTaskBatch(
  entries: readonly EventBatchEntry[],
): string {
  const groups = new Map<
    string,
    {
      about?: string;
      instructions: string;
      people: string[];
      events: TaskBatchEvent[];
    }
  >();
  for (const { watchId, facts, eventType, source } of entries) {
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
      eventType,
      guidance: facts.guidance,
      source,
      trustedSummary: facts.trustedSummary,
      verifiedDetails: facts.verifiedDetails,
      authorText: facts.authorText,
      externalText: facts.externalText,
      doneBy: facts.doneBy,
    });
  }
  return renderTaskBatchInput({ groups: [...groups.values()] });
}

function messageEvent(message: InboundMessage): ThreadMessageEvent[] {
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

export function eventBatchMessageMeta(
  messages: readonly InboundMessage[],
): Pick<
  ThreadMessageMeta,
  | "eventIdentifier"
  | "eventNamespace"
  | "eventObjectType"
  | "eventStatus"
  | "eventType"
  | "eventWatchId"
  | "events"
  | "requestText"
  | "reviewItemChanges"
  | "senderIdentityId"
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
  const authorText = primary
    ? readEventTaskFacts(primary)?.facts.authorText
    : undefined;
  return {
    eventType: metadata.event.eventType,
    ...(authorText && isVerifiedPerson(authorText)
      ? { requestText: authorText.text }
      : undefined),
    eventNamespace: metadata.event.namespace,
    eventIdentifier: metadata.event.identifier,
    eventObjectType: metadata.event.objectType,
    ...(metadata.event.status
      ? { eventStatus: metadata.event.status }
      : undefined),
    ...(metadata.event.subscriptionId
      ? { eventWatchId: metadata.event.subscriptionId }
      : undefined),
    ...(metadata.event.senderIdentityId
      ? { senderIdentityId: metadata.event.senderIdentityId }
      : undefined),
    ...(metadata.event.trustedSummary
      ? { trustedSummary: metadata.event.trustedSummary }
      : undefined),
    ...(events.length ? { events } : undefined),
    ...(reviewItemChanges.length ? { reviewItemChanges } : undefined),
  };
}

function eventMessageAuthor(
  author: AuthorTrust | undefined,
): Pick<InboundMessage["input"], "authorId" | "authorIdentityId"> {
  if (author?.status === "trusted" && !author.identityId) {
    return { authorId: eventBotAuthorId(author.provider, author.handle) };
  }
  return { authorId: EVENT_AUTHOR_ID, authorIdentityId: SYSTEM_IDENTITY_ID };
}

function watchedRequesterIdentityId(
  subscription: Pick<Watch, "requesterIdentityId">,
  author: AuthorTrust | undefined,
): string | undefined {
  return author?.status === "trusted" && author.text && author.identityId
    ? author.identityId
    : subscription.requesterIdentityId;
}

export function createEventInboundMessage(input: {
  event: EventNotification;
  subscription: Pick<
    Watch,
    "threadId" | "creator" | "credentialSubject" | "id" | "requesterIdentityId"
  >;
  text: string;
  task?: EventTaskFacts;
  author?: AuthorTrust;
  receivedAtMs?: number;
  status?: string;
}): InboundMessage {
  const requesterIdentityId = watchedRequesterIdentityId(
    input.subscription,
    input.author,
  );
  const metadata: EventMailboxMetadata = {
    kind: "event",
    ...(requesterIdentityId ? { requesterIdentityId } : undefined),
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
    threadId: input.subscription.threadId,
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

export async function addQuietEventNote(
  app: Pick<ThreadsContext, "stores">,
  args: {
    event: EventNotification;
    subscription: Pick<Watch, "threadId" | "id" | "label">;
  },
): Promise<void> {
  const { event, subscription } = args;
  await addThreadNote(app, {
    threadId: subscription.threadId,
    createdAtMs: event.occurredAtMs,
    key: `quiet_event:${subscription.id}:${event.eventKey}`,
    text: `A Watch received this Event quietly: it started no Turn, and nobody was told. Use it as current state. Do not tell people about it unless they ask or your work needs it. ${subscription.label}, ${event.eventType}: ${event.trustedSummary}`,
  });
}

export async function enqueueEventNotification(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  args: {
    author?: AuthorTrust;
    doneBy?: EventDoneBy | undefined;
    event: EventNotification;
    people?: readonly string[] | undefined;
    subscription: Watch;
    state?: StateAdapter | undefined;
  },
): Promise<AppendInboundMessageResult | { status: "held" }> {
  const task = eventTaskFacts(
    app,
    args.subscription,
    args.event,
    args.people,
    args.doneBy,
    args.author,
  );
  return await enqueueAutomatedInput(app, {
    message: createEventInboundMessage({
      author: args.author,
      event: args.event,
      subscription: {
        threadId: args.subscription.threadId,
        creator: args.subscription.creator,
        credentialSubject: args.subscription.credentialSubject,
        id: args.subscription.id,
        requesterIdentityId: args.subscription.requesterIdentityId,
      },
      task,
      text: renderTaskInput({
        ...task,
        event: args.event.eventType,
        source: args.event.namespace,
      }),
    }),
  });
}
