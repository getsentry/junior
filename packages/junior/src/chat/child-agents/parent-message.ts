import type { Actor } from "@sentry/junior-plugin-api";
import type { CredentialContext } from "@/chat/credentials/context";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import { type InboundMessage } from "@/turn-steps/inbound-message";
import { FORK_INSTRUCTIONS } from "./fork-history";
import { getParentMessageId } from "./ids";
import { renderParentAgentTask } from "@/chat/input-tags";
import { agentTypeInstructions, type AgentType } from "./agent-types";
import { type ParentMessage } from "./parent-message-input";

function parentMessageAuthorId(parentThreadId: string): string {
  return `${PARENT_MESSAGE_AUTHOR_PREFIX}${parentThreadId}`;
}

const PARENT_MESSAGE_AUTHOR_PREFIX = "parent-agent:";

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

export function parentTaskText(args: {
  agentType?: AgentType | undefined;
  fork?: true | undefined;
  text: string;
}): string {
  const instructions = [
    args.fork ? FORK_INSTRUCTIONS : undefined,
    agentTypeInstructions(args.agentType),
  ].filter((text) => text !== undefined);
  return renderParentAgentTask([
    ...instructions.flatMap((text) => [text, ""]),
    args.text,
  ]);
}

export function parentMessageAuthor(parentThreadId: string) {
  return {
    fullName: "Parent agent",
    isBot: true,
    userId: parentMessageAuthorId(parentThreadId),
  } as const;
}

export function isParentMessageAuthor(
  author: { userId?: unknown } | undefined,
): boolean {
  return (
    typeof author?.userId === "string" &&
    author.userId.startsWith(PARENT_MESSAGE_AUTHOR_PREFIX)
  );
}
