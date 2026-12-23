import type { BaseContext } from "@/base-context";
import {
  credentialSubjectSchema,
  type CredentialSubject,
} from "@/chat/credentials/context";
import { verifyTimerWatchCredentialSubject } from "@/chat/credentials/subject";
import {
  isEventMailboxMetadata,
  type EventMailboxMetadata,
} from "@/chat/events/mailbox-metadata";
import {
  eventTaskFactsSchema,
  type EventTaskFacts,
} from "@/chat/events/watch-creator";
import { isVerifiedPerson } from "@/chat/identities/author-text";
import type {
  ThreadMessageEvent,
  ThreadMessageMeta,
} from "@/threads/message-meta";
import type { InboundMessage } from "./inbound-message";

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
