import { isDeepStrictEqual } from "node:util";
import type { Actor } from "@sentry/junior-plugin-api";
import { isUserActor } from "@/chat/actor";
import { readParentMessage } from "@/chat/child-agents/parent-message-input";
import { sameActorIdentity } from "@/threads/provenance";
import type { CredentialContext } from "@/chat/credentials/context";
import type { TurnRecord } from "./checkpoint";
import type { ThreadWorkState, InboundMessage } from "./store";

interface TurnOwner {
  authorId?: string | undefined;
  credentials?: {
    actor: Actor;
    credentialContext?: CredentialContext | undefined;
  };
  identityId?: string | undefined;
  source?: string | undefined;
}

function inputOwner(message: InboundMessage): TurnOwner {
  const parentMessage = readParentMessage(message);
  return {
    authorId: message.input.authorId,
    ...(parentMessage
      ? {
          credentials: {
            actor: parentMessage.actor,
            credentialContext: parentMessage.credentialContext,
          },
        }
      : undefined),
    identityId: message.input.authorIdentityId,
    source: message.source,
  };
}

type TurnOwnerFacts = Pick<TurnRecord, "actor" | "actorIdentityId" | "source">;

function turnOwner(turn: TurnOwnerFacts): TurnOwner {
  return {
    authorId: isUserActor(turn.actor) ? turn.actor.userId : undefined,
    identityId: turn.actorIdentityId,
    source: turn.source?.kind,
  };
}

function hasSameOwner(a: TurnOwner, b: TurnOwner): boolean {
  if (a.source && b.source && a.source !== b.source) return false;
  if (
    a.credentials &&
    b.credentials &&
    !hasSameCredentials(a.credentials, b.credentials)
  ) {
    return false;
  }
  const sameIdentity =
    a.identityId && b.identityId ? a.identityId === b.identityId : undefined;
  const sameAuthor =
    a.authorId && b.authorId ? a.authorId === b.authorId : undefined;
  return (
    sameIdentity !== false &&
    sameAuthor !== false &&
    (sameIdentity ?? sameAuthor) === true
  );
}

function hasSameCredentials(
  a: NonNullable<TurnOwner["credentials"]>,
  b: NonNullable<TurnOwner["credentials"]>,
): boolean {
  return (
    sameActorIdentity(a.actor, b.actor) &&
    isDeepStrictEqual(a.credentialContext, b.credentialContext)
  );
}

export function canShareTurn(a: InboundMessage, b: InboundMessage): boolean {
  return hasSameOwner(inputOwner(a), inputOwner(b));
}

export function canJoinTurn(
  turn: TurnOwnerFacts,
  message: InboundMessage,
): boolean {
  return hasSameOwner(turnOwner(turn), inputOwner(message));
}

function selectContiguousTurnBatch(
  messages: readonly InboundMessage[],
): InboundMessage[] {
  const first = messages[0];
  if (!first) {
    return [];
  }
  const nextTurnIndex = messages.findIndex(
    (message, index) => index > 0 && !canShareTurn(first, message),
  );
  return messages.slice(
    0,
    nextTurnIndex === -1 ? messages.length : nextTurnIndex,
  );
}

export function isAttemptInterrupt(
  message: InboundMessage,
  work: Pick<ThreadWorkState, "execution">,
): boolean {
  return (
    message.delivery === "interrupt" &&
    !(work.execution.status === "paused" && message.source === "web")
  );
}

export function selectAttemptMessages(work: ThreadWorkState): InboundMessage[] {
  const messages = work.messages;
  const interrupts = messages.filter((message) =>
    isAttemptInterrupt(message, work),
  );
  if (interrupts.length > 0) {
    return selectContiguousTurnBatch(interrupts);
  }
  if (work.execution.status === "paused") return [];
  const nonEventMessages = messages.filter(
    (message) => message.source !== "event",
  );
  return selectContiguousTurnBatch(
    nonEventMessages.length > 0 ? nonEventMessages : messages,
  );
}
