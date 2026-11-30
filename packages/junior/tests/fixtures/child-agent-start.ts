import { type AppContext } from "@/app/context";
import type { Actor } from "@sentry/junior-plugin-api";
import type { StateAdapter } from "chat";
import { spawnChildAgent } from "@/chat/child-agents/create";
import { buildParentMessage } from "@/chat/child-agents/parent-message";
import type { AgentConfig } from "@/chat/conversations/agent-config";
import type { ConversationStore } from "@/chat/conversations/store";
import type { CredentialContext } from "@/chat/credentials/context";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { appendAndEnqueueInboundMessage } from "@/chat/task-execution/store";

/**
 * Put a parent message in a child's mailbox with no parent lock or capacity
 * check. `from`
 * overrides the parent that the message names, and `authorId` its author id,
 * so a test can send one that the child must drop.
 */
export async function sendParentMessage(
  app: AppContext,
  args: {
    actor: Actor;
    authorId?: string;
    childConversationId: string;
    credentialContext?: CredentialContext;
    fork?: true;
    from?: string;
    idempotencyKey: string;
    parentConversationId: string;
    queue: ConversationWorkQueue;
    state?: StateAdapter;
    text?: string | undefined;
  },
): Promise<string> {
  const message = buildParentMessage({
    actor: args.actor,
    childConversationId: args.childConversationId,
    credentialContext: args.credentialContext,
    fork: args.fork,
    idempotencyKey: args.idempotencyKey,
    nowMs: Date.now(),
    parentConversationId: args.from ?? args.parentConversationId,
    parentToolCallId: args.idempotencyKey,
    text: args.text ?? "Check the deploy.",
  });
  if (args.authorId) {
    message.input.authorId = args.authorId;
  }
  await appendAndEnqueueInboundMessage(app, {
    message,
    queue: args.queue,
    state: args.state ?? app.state,
  });
  return message.inboundMessageId;
}

/**
 * Spawn a child agent as `startAgent` does: the child Conversation with its
 * agent config, and its task as a parent message in its mailbox.
 */
export async function startChildAgent(
  app: AppContext,
  args: {
    actor: Actor;
    agentConfig?: AgentConfig;
    agentName?: string;
    conversationStore: ConversationStore;
    credentialContext?: CredentialContext;
    idempotencyKey: string;
    kind?: "task" | "thread";
    nowMs?: number;
    parentConversationId: string;
    queue: ConversationWorkQueue;
    state?: StateAdapter;
    task?: string;
    title?: string;
  },
): Promise<string> {
  const { childConversationId } = await spawnChildAgent(
    app,
    {
      actor: args.actor,
      ...args.agentConfig,
      ...(args.agentName ? { agentName: args.agentName } : undefined),
      ...(args.credentialContext
        ? { credentialContext: args.credentialContext }
        : undefined),
      idempotencyKey: args.idempotencyKey,
      input: args.task ?? "Check the deploy.",
      ...(args.kind ? { kind: args.kind } : undefined),
      parentConversationId: args.parentConversationId,
      parentToolCallId: args.idempotencyKey,
      parentTurnId: args.idempotencyKey,
      ...(args.title ? { title: args.title } : undefined),
    },
    {
      conversationStore: args.conversationStore,
      queue: args.queue,
      state: args.state,
    },
    args.nowMs,
  );
  return childConversationId;
}
