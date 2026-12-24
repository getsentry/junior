import type { ThreadsContext } from "@/threads/context";
import type { BaseContext } from "@/base-context";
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
import type { InboundMessage } from "@/turn-inputs/inbound-message";
import { AgentMessageTargetError } from "./errors";
import { TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE } from "@/chat/events/agent-event-type";
import { PARENT_AGENT_TARGET } from "./types";

async function requireTopLevelAgentAccess(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  args: {
    senderThreadId: string;
    to: string;
  },
): Promise<void> {
  const notReachable = new AgentMessageTargetError(
    `"${args.to}" is not "${PARENT_AGENT_TARGET}", a child agent of this conversation, or a top-level agent that you can message`,
  );
  if (args.to === args.senderThreadId) {
    throw new AgentMessageTargetError(`"${args.to}" is this conversation`);
  }
  const threadStore = app.stores.threads;
  const [senderThread, target] = await Promise.all([
    threadStore.get({ threadId: args.senderThreadId }),
    threadStore.get({ threadId: args.to }),
  ]);
  if (senderThread?.parentThreadId) {
    throw new AgentMessageTargetError(
      `"${args.to}" is not "${PARENT_AGENT_TARGET}" or a child agent of this conversation`,
    );
  }
  if (!target || target.parentThreadId) {
    throw notReachable;
  }
  const access = await readThreadAccessFromSql(app.sql.db(), [
    args.senderThreadId,
    args.to,
  ]);
  const sender = access.get(args.senderThreadId);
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
  senderThreadId: string;
  text: string;
}): string {
  return renderDataTag(
    "agent-message",
    {
      thread_id: args.senderThreadId,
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
  requesterIdentityId?: string | undefined;
  senderActor: Actor;
  senderThreadId: string;
  text: string;
  to: string;
};

async function readSenderIdentityId(
  app: Pick<BaseContext, "sql">,
  actor: Actor,
): Promise<string | undefined> {
  const id = await findActorIdentityId(app.sql.db(), actor);
  return id === SYSTEM_IDENTITY_ID ? undefined : id;
}

export async function topLevelAgentMessageInput(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  args: TopLevelAgentMessage,
): Promise<InboundMessage> {
  const [, senderIdentityId] = await Promise.all([
    requireTopLevelAgentAccess(app, args),
    readSenderIdentityId(app, args.senderActor),
  ]);
  const nowMs = args.nowMs ?? Date.now();
  const inboundMessageId = `agent-message:${args.senderThreadId}:${args.messageKey}`;
  const summary = `Top-level agent ${args.senderThreadId} sent a message.`;
  const metadata: EventMailboxMetadata = {
    kind: "event",
    ...(args.requesterIdentityId
      ? { requesterIdentityId: args.requesterIdentityId }
      : undefined),
    event: {
      eventKey: inboundMessageId,
      eventType: TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE,
      identifier: args.senderThreadId,
      namespace: CORE_EVENT_NAMESPACE,
      trustedSummary: summary,
      ...(senderIdentityId ? { senderIdentityId } : undefined),
    },
  };
  return {
    threadId: args.to,
    createdAtMs: nowMs,
    delivery: "defer",
    inboundMessageId,
    input: {
      authorId: `agent-message:${args.senderThreadId}`,
      authorIdentityId: SYSTEM_IDENTITY_ID,
      metadata,
      text: renderTopLevelMessageInput({
        senderThreadId: args.senderThreadId,
        text: args.text,
      }),
    },
    receivedAtMs: nowMs,
    source: "event",
  };
}
