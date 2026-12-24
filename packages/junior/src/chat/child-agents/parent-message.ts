import { parentMessageAuthorId } from "@/threads/parent-message-author";
import type { Actor } from "@sentry/junior-plugin-api";
import type { CredentialContext } from "@/chat/credentials/context";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import { type InboundMessage } from "@/turn-inputs/inbound-message";
import { getParentMessageId } from "./ids";
import { type ParentMessage } from "@/turn-inputs/parent-message-input";

export function buildParentMessage(args: {
  actor: Actor;
  actorIdentityId?: string | undefined;
  requesterIdentityId?: string | undefined;
  childThreadId: string;
  credentialContext?: CredentialContext | undefined;
  fork?: true | undefined;
  idempotencyKey: string;
  nowMs: number;
  parentThreadId: string;
  parentToolCallId: string;
  text: string;
}): InboundMessage {
  const inboundMessageId = getParentMessageId(
    args.parentThreadId,
    args.idempotencyKey,
  );
  return {
    threadId: args.childThreadId,
    createdAtMs: args.nowMs,
    delivery: "defer",
    inboundMessageId,
    input: {
      authorId: parentMessageAuthorId(args.parentThreadId),
      authorIdentityId: SYSTEM_IDENTITY_ID,
      metadata: {
        actor: args.actor,
        ...(args.actorIdentityId
          ? { actorIdentityId: args.actorIdentityId }
          : undefined),
        ...(args.requesterIdentityId
          ? { requesterIdentityId: args.requesterIdentityId }
          : undefined),
        ...(args.credentialContext
          ? { credentialContext: args.credentialContext }
          : undefined),
        ...(args.fork ? { fork: true } : undefined),
        kind: "parent_message",
        parentThreadId: args.parentThreadId,
        parentToolCallId: args.parentToolCallId,
      } satisfies ParentMessage,
      text: args.text,
    },
    receivedAtMs: args.nowMs,
    source: "internal",
  };
}

export type ParentMessageDelivery = "message" | "new_child";
