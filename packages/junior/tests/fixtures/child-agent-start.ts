import { type AppContext } from "@/app/context";
import type { Actor } from "@sentry/junior-plugin-api";
import type { StateAdapter } from "chat";
import { spawnChildAgent } from "@/chat/child-agents/create";
import { buildParentMessage } from "@/chat/child-agents/parent-message";
import type { AgentConfig } from "@/threads/agent-config";
import type { ThreadStore } from "@/threads/store";
import type { CredentialContext } from "@/chat/credentials/context";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { appendAndEnqueueInboundMessage } from "@/chat/task-execution/store";

export async function sendParentMessage(
  app: AppContext,
  args: {
    actor: Actor;
    authorId?: string;
    childThreadId: string;
    credentialContext?: CredentialContext;
    fork?: true;
    from?: string;
    idempotencyKey: string;
    parentThreadId: string;
    queue: ThreadWorkQueue;
    state?: StateAdapter;
    text?: string | undefined;
  },
): Promise<string> {
  const message = buildParentMessage({
    actor: args.actor,
    childThreadId: args.childThreadId,
    credentialContext: args.credentialContext,
    fork: args.fork,
    idempotencyKey: args.idempotencyKey,
    nowMs: Date.now(),
    parentThreadId: args.from ?? args.parentThreadId,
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

export async function startChildAgent(
  app: AppContext,
  args: {
    actor: Actor;
    agentConfig?: AgentConfig;
    agentName?: string;
    conversationStore: ThreadStore;
    credentialContext?: CredentialContext;
    idempotencyKey: string;
    kind?: "task" | "thread";
    nowMs?: number;
    parentThreadId: string;
    queue: ThreadWorkQueue;
    state?: StateAdapter;
    task?: string;
    title?: string;
  },
): Promise<string> {
  const { childThreadId } = await spawnChildAgent(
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
      parentThreadId: args.parentThreadId,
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
  return childThreadId;
}
