import type { AppContext } from "@/app/context-types";
import type { Actor } from "@sentry/junior-plugin-api";
import type { StateAdapter } from "chat";
import type { AgentInstruction, AgentRun } from "@/chat/agent/types";
import { agentInstructionProvenance } from "@/threads/provenance";
import type { ThreadStore } from "@/threads/store";
import { getThreadStoppedAtMs, resumeThreadTree } from "@/threads/stop-state";
import type { CredentialContext } from "@/chat/credentials/context";
import { logWarn } from "@/chat/logging";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import {
  appendInboundMessage,
  dropPendingMessages,
  getThreadWorkState,
  releaseInboundMessage,
  type InboundMessage,
} from "@/chat/task-execution/store";
import { FORK_INSTRUCTIONS } from "./fork-history";
import { getParentMessageId } from "./ids";
import { readAgentConfig } from "@/threads/agent-config";
import { renderParentAgentTask } from "@/chat/input-tags";
import { agentTypeInstructions, type AgentType } from "./agent-types";
import { readParentMessage, type ParentMessage } from "./parent-message-input";

function parentMessageAuthorId(parentThreadId: string): string {
  return `${PARENT_MESSAGE_AUTHOR_PREFIX}${parentThreadId}`;
}

const PARENT_MESSAGE_AUTHOR_PREFIX = "parent-agent:";

export function buildParentMessage(args: {
  actor: Actor;
  actorIdentityId?: string | undefined;
  childConversationId: string;
  credentialContext?: CredentialContext | undefined;
  fork?: true | undefined;
  idempotencyKey: string;
  nowMs: number;
  parentConversationId: string;
  parentToolCallId: string;
  text: string;
}): InboundMessage {
  const inboundMessageId = getParentMessageId(
    args.parentConversationId,
    args.idempotencyKey,
  );
  return {
    conversationId: args.childConversationId,
    createdAtMs: args.nowMs,
    delivery: "defer",
    inboundMessageId,
    input: {
      authorId: parentMessageAuthorId(args.parentConversationId),
      authorIdentityId: SYSTEM_IDENTITY_ID,
      metadata: {
        actor: args.actor,
        ...(args.actorIdentityId
          ? { actorIdentityId: args.actorIdentityId }
          : undefined),
        ...(args.credentialContext
          ? { credentialContext: args.credentialContext }
          : undefined),
        ...(args.fork ? { fork: true } : undefined),
        kind: "parent_message",
        parentConversationId: args.parentConversationId,
        parentToolCallId: args.parentToolCallId,
      } satisfies ParentMessage,
      text: args.text,
    },
    receivedAtMs: args.nowMs,
    source: "internal",
  };
}

export type ParentMessageDelivery = "message" | "new_child";

export async function appendParentMessage(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  message: InboundMessage,
  delivery: ParentMessageDelivery,
  options: {
    conversationStore?: ThreadStore | undefined;
    state?: StateAdapter | undefined;
  },
): Promise<void> {
  const threadId = message.conversationId;
  const state = options.state ?? app.state;
  const work = await getThreadWorkState({
    conversationId: threadId,
    state,
  });
  const waiting = work?.messages.some(
    (pending) => pending.inboundMessageId === message.inboundMessageId,
  );
  if (delivery === "new_child") {
    if (!waiting) {
      await releaseInboundMessage({ message, state });
    }
  } else {
    if (work?.execution.inboundMessageIds.includes(message.inboundMessageId)) {
      return;
    }
    await endStopForParentMessage(app, message);
  }
  const { status } = await appendInboundMessage(app, {
    message,
    ...(options.conversationStore
      ? { conversationStore: options.conversationStore }
      : undefined),
    nowMs: message.receivedAtMs,
    state,
  });
  if (delivery === "new_child") {
    if (status === "duplicate" && !waiting) {
      throw new Error(
        `Task of new child ${threadId} was taken before it was appended`,
      );
    }
  }
}

async function endStopForParentMessage(
  app: Pick<AppContext, "sql">,
  message: InboundMessage,
): Promise<void> {
  const stoppedAtMs = await getThreadStoppedAtMs(app, message.conversationId);
  if (stoppedAtMs !== undefined && message.createdAtMs > stoppedAtMs) {
    await resumeThreadTree(app, message.conversationId, message.createdAtMs);
  }
}

export async function dropWaitingParentMessages(
  app: Pick<AppContext, "config" | "stores">,
  threadId: string,
  state: StateAdapter,
): Promise<void> {
  const work = await getThreadWorkState({ conversationId: threadId, state });
  const waiting = (work?.messages ?? []).flatMap((message) => {
    const parentMessage = readParentMessage(message);
    return parentMessage ? [{ message, parentMessage }] : [];
  });
  if (waiting.length === 0) {
    return;
  }
  await dropPendingMessages(app, {
    conversationId: threadId,
    inboundMessageIds: waiting.map(({ message }) => message.inboundMessageId),
    state,
  });
  for (const { message, parentMessage } of waiting) {
    logDroppedParentMessage(message, parentMessage);
  }
}

export function hasParentMessageAuthor(
  message: InboundMessage,
  parentMessage: ParentMessage,
): boolean {
  return (
    message.input.authorId ===
    parentMessageAuthorId(parentMessage.parentConversationId)
  );
}

export function logDroppedParentMessage(
  message: InboundMessage,
  parentMessage: ParentMessage,
): void {
  logWarn("agent.parent_message.dropped", {
    "app.conversation_id": message.conversationId,
    "app.inbound_message_id": message.inboundMessageId,
    "app.parent_conversation_id": parentMessage.parentConversationId,
  });
}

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

export async function parentMessageText(
  app: Pick<AppContext, "sql">,
  message: InboundMessage,
  parentMessage: ParentMessage,
): Promise<string> {
  const options = await readAgentConfig(app, message.conversationId);
  return parentTaskText({
    agentType: options?.agentType,
    fork: parentMessage.fork,
    text: message.input.text,
  });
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

export async function childAgentTurnOptions(
  app: Pick<AppContext, "sql">,
  args: {
    actor: Actor;
    conversationId: string;
    fromChildAgent: boolean;
    fromParent: boolean;
  },
): Promise<{
  instruction: Pick<AgentInstruction, "provenance">;
  run: Pick<AgentRun, "reasoning">;
}> {
  const options = await readAgentConfig(app, args.conversationId);
  return {
    instruction: args.fromParent
      ? { provenance: agentInstructionProvenance }
      : args.fromChildAgent
        ? { provenance: { authority: "context", actor: args.actor } }
        : {},
    run: options?.reasoningLevel ? { reasoning: options.reasoningLevel } : {},
  };
}
