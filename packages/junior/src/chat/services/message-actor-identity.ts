import type { Author, Message } from "chat";
import {
  createActor,
  createSlackActor,
  isActorUserId,
  parseActorUserId,
  type SlackActor,
  type SlackActorProfile,
  type UserActor,
} from "@/chat/actor";
import { mapBounded } from "@/chat/fan-out";

const messageActors = new WeakMap<Message, UserActor>();
// What ingress learned about a message's author.
const messageAuthors = new WeakMap<
  Message,
  { identityId?: string; trusted?: true }
>();
interface MessageAuthorIdentity {
  email?: string;
  fullName?: string;
  userId: string;
  userName?: string;
}

type MessageActorIdentity = UserActor | MessageAuthorIdentity;

function canonicalUserId(author: Author, actor: UserActor): string {
  const authorUserId = parseActorUserId(author.userId);
  if (authorUserId && authorUserId !== actor.userId) {
    throw new Error("Message actor user id mismatch");
  }
  const userId = authorUserId ?? actor.userId;
  if (!userId) {
    throw new Error("Message actor requires a user id");
  }
  return userId;
}

function actorFromAuthor(author: Author): MessageActorIdentity | undefined {
  const userId = parseActorUserId(author.userId);
  return userId ? { userId } : undefined;
}

function applyActorToAuthor(author: Author, actor: UserActor): void {
  if (!isActorUserId(actor.userId)) {
    throw new Error("Message actor requires a user id");
  }
  author.userId = actor.userId;
  author.userName = actor.userName ?? "";
  author.fullName = actor.fullName ?? "";
}

/** Preserve runtime-owned identity on Chat SDK messages before persistence. */
export function bindMessageActorIdentity(
  message: Message,
  actor: UserActor,
): UserActor {
  const userId = canonicalUserId(message.author, actor);
  const currentActor = createActor(actor, {
    platform: actor.platform,
    ...(actor.platform === "slack" ? { teamId: actor.teamId } : undefined),
    userId,
  });
  if (!currentActor) {
    throw new Error("Message actor requires a user id");
  }
  messageActors.set(message, currentActor);
  applyActorToAuthor(message.author, currentActor);
  return currentActor;
}

/**
 * Keep the author Identity id that ingress resolved, next to the Actor.
 * The Message write reads it, so the write does not guess the author again.
 */
export function bindMessageAuthorIdentityId(
  message: Message,
  authorIdentityId: string | undefined,
): void {
  if (authorIdentityId) {
    messageAuthors.set(message, {
      ...messageAuthors.get(message),
      identityId: authorIdentityId,
    });
  }
}

/**
 * Mark a message whose author passed the allowed-domain check. Only such a
 * Slack line can authorize, so a message without the mark fails closed.
 */
export function markMessageAuthorTrusted(message: Message): void {
  messageAuthors.set(message, {
    ...messageAuthors.get(message),
    trusted: true,
  });
}

/** Whether ingress marked the message's author as trusted. */
export function isMessageAuthorTrusted(message: Message): boolean {
  return messageAuthors.get(message)?.trusted === true;
}

/** Read the author Identity id that ingress bound to a Chat SDK message. */
export function getMessageAuthorIdentityId(
  message: Message,
): string | undefined {
  return messageAuthors.get(message)?.identityId;
}

/** Read message identity without promoting adapter display fallbacks. */
export function getMessageActorIdentity(
  message: Message,
): MessageActorIdentity | undefined {
  return messageActors.get(message) ?? actorFromAuthor(message.author);
}

/** Attach Slack display fields only after the author id is exact. */
export async function ensureSlackMessageActorIdentity(
  message: Message,
  teamId: string,
  lookupSlackUser: (
    teamId: string,
    userId: string,
  ) => Promise<SlackActorProfile | null | undefined>,
): Promise<SlackActor> {
  const existing = messageActors.get(message);
  if (existing) {
    if (existing.platform !== "slack") {
      throw new Error("Slack message actor identity requires a Slack actor");
    }
    return existing;
  }
  const userId = parseActorUserId(message.author.userId);
  if (!userId) {
    throw new Error("Slack message actor identity requires a user id");
  }
  const actor = bindMessageActorIdentity(
    message,
    createSlackActor(teamId, userId, await lookupSlackUser(teamId, userId)),
  );
  if (actor.platform !== "slack") {
    throw new Error("Slack message actor identity requires a Slack actor");
  }
  return actor;
}

/**
 * Looks up the Slack profile of each fetched thread message's author that
 * has no display name yet, as a Turn does before it seeds the thread.
 */
export async function ensureSlackThreadMessageActors(
  messages: Message[],
  teamId: string,
  lookupSlackUser: (
    teamId: string,
    userId: string,
  ) => Promise<SlackActorProfile | null | undefined>,
): Promise<void> {
  await mapBounded(
    messages.filter((message) => {
      const actor = getMessageActorIdentity(message);
      return (
        !message.author.isMe &&
        Boolean(actor?.userId) &&
        !actor?.fullName &&
        !actor?.userName
      );
    }),
    (message) =>
      ensureSlackMessageActorIdentity(message, teamId, lookupSlackUser),
  );
}
