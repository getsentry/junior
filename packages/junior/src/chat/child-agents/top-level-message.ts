import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import { canAccessThread, readThreadAccessFromSql } from "@/threads/access";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import type { EventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import type { Actor } from "@/chat/actor";
import {
  findActorIdentityId,
  SYSTEM_IDENTITY_ID,
} from "@/chat/identities/actor";
import {
  renderDataTag,
  TOP_LEVEL_AGENT_USE,
  TOP_LEVEL_AGENT_WRITER,
} from "@/chat/input-tags";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import type { InboundMessage } from "@/chat/task-execution/store";
import { enqueueAutomatedInput } from "@/threads/session-stop";
import { AgentMessageTargetError } from "./errors";
import { TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE } from "./result-event-type";
import { PARENT_AGENT_TARGET } from "./types";

async function requireTopLevelAgentAccess(
  app: Pick<AppContext, "sql" | "stores">,
  args: {
    senderConversationId: string;
    to: string;
  },
): Promise<void> {
  const notReachable = new AgentMessageTargetError(
    `"${args.to}" is not "${PARENT_AGENT_TARGET}", a child agent of this conversation, or a top-level agent that you can message`,
  );
  if (args.to === args.senderConversationId) {
    throw new AgentMessageTargetError(`"${args.to}" is this conversation`);
  }
  const conversationStore = app.stores.conversations;
  const [senderConversation, target] = await Promise.all([
    conversationStore.get({ conversationId: args.senderConversationId }),
    conversationStore.get({ conversationId: args.to }),
  ]);
  if (senderConversation?.parentConversationId) {
    throw new AgentMessageTargetError(
      `"${args.to}" is not "${PARENT_AGENT_TARGET}" or a child agent of this conversation`,
    );
  }
  if (!target || target.parentConversationId) {
    throw notReachable;
  }
  const access = await readThreadAccessFromSql(app.sql.db(), [
    args.senderConversationId,
    args.to,
  ]);
  const sender = access.get(args.senderConversationId);
  const receiver = access.get(args.to);
  if (
    !sender ||
    !receiver ||
    !canAccessThread({ requester: sender, target: receiver })
  ) {
    throw notReachable;
  }
  if (receiver.visibility === "public" && sender.visibility !== "public") {
    throw new AgentMessageTargetError(
      `"${args.to}" is a public conversation and this conversation is private. A private conversation can message only conversations in its own channel or DM`,
    );
  }
}

function renderTopLevelMessageInput(args: {
  senderConversationId: string;
  text: string;
}): string {
  return renderDataTag(
    "agent-message",
    {
      conversation_id: args.senderConversationId,
      source: "top_level_agent",
    },
    TOP_LEVEL_AGENT_WRITER,
    args.text.trim(),
    TOP_LEVEL_AGENT_USE,
  );
}

type TopLevelAgentMessage = {
  messageKey: string;
  nowMs?: number;
  senderActor: Actor;
  senderConversationId: string;
  text: string;
  to: string;
};

async function readSenderIdentityId(
  app: Pick<AppContext, "sql">,
  actor: Actor,
): Promise<string | undefined> {
  const id = await findActorIdentityId(app.sql.db(), actor);
  return id === SYSTEM_IDENTITY_ID ? undefined : id;
}

export async function topLevelAgentMessageInput(
  app: Pick<AppContext, "sql" | "stores">,
  args: TopLevelAgentMessage,
): Promise<InboundMessage> {
  const [, senderIdentityId] = await Promise.all([
    requireTopLevelAgentAccess(app, args),
    readSenderIdentityId(app, args.senderActor),
  ]);
  const nowMs = args.nowMs ?? Date.now();
  const inboundMessageId = `agent-message:${args.senderConversationId}:${args.messageKey}`;
  const summary = `Top-level agent ${args.senderConversationId} sent a message.`;
  const metadata: EventMailboxMetadata = {
    kind: "event",
    event: {
      eventKey: inboundMessageId,
      eventType: TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE,
      identifier: args.senderConversationId,
      namespace: CORE_EVENT_NAMESPACE,
      trustedSummary: summary,
      ...(senderIdentityId ? { senderIdentityId } : undefined),
    },
  };
  return {
    conversationId: args.to,
    createdAtMs: nowMs,
    delivery: "defer",
    inboundMessageId,
    input: {
      authorId: `agent-message:${args.senderConversationId}`,
      authorIdentityId: SYSTEM_IDENTITY_ID,
      metadata,
      text: renderTopLevelMessageInput({
        senderConversationId: args.senderConversationId,
        text: args.text,
      }),
    },
    receivedAtMs: nowMs,
    source: "event",
  };
}

export async function enqueueTopLevelAgentMessage(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: TopLevelAgentMessage & {
    queue: ThreadWorkQueue;
    state?: StateAdapter | undefined;
  },
): Promise<void> {
  await enqueueAutomatedInput(app, {
    message: await topLevelAgentMessageInput(app, args),
    queue: args.queue,
    queueDelayMs: app.config.bot.eventWaitMs,
    state: args.state ?? app.state,
  });
}
