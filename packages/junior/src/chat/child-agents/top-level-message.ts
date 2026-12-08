/**
 * Agent messages between top-level agents: root Conversations that are not
 * in the same agent tree. A message wakes the target like any other Event.
 * The target runs it as the event system Actor, so the sender's Actor and
 * credentials never reach the target. The Event stores only who that Actor
 * is, so the dashboard can name them.
 */
import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import {
  canAccessConversation,
  readConversationAccessFromSql,
} from "@/conversations/access";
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
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import type { InboundMessage } from "@/chat/task-execution/store";
import { enqueueAutomatedInput } from "@/conversations/session-stop";
import { AgentMessageTargetError } from "./errors";
import { TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE } from "./result-event-type";
import { PARENT_AGENT_TARGET } from "./types";

/**
 * Check that a top-level agent can message another top-level agent under
 * `policies/conversation-access.md`. Public agents can message each other.
 * A private agent can message only agents at its own Destination, such as
 * another thread in the same private Slack channel.
 * Every target that the sender cannot reach gets the same error, so the
 * error does not show that a private Conversation exists.
 */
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
  const access = await readConversationAccessFromSql(app.sql.db(), [
    args.senderConversationId,
    args.to,
  ]);
  const sender = access.get(args.senderConversationId);
  const receiver = access.get(args.to);
  if (
    !sender ||
    !receiver ||
    !canAccessConversation({ requester: sender, target: receiver })
  ) {
    throw notReachable;
  }
  // A message writes the sender's data into the target. Private data never
  // enters a public Conversation. The target is public, so this error shows
  // nothing private.
  if (receiver.visibility === "public" && sender.visibility !== "public") {
    throw new AgentMessageTargetError(
      `"${args.to}" is a public conversation and this conversation is private. A private conversation can message only conversations in its own channel or DM`,
    );
  }
}

// Another agent wrote the text, so it is escaped data. The lead sentence
// says how to answer it, because the reply of this Turn never reaches it.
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

/** One message from a top-level agent to another top-level agent. */
type TopLevelAgentMessage = {
  messageKey: string;
  nowMs?: number;
  /** The Actor of the sender's Turn. The target only names them. */
  senderActor: Actor;
  senderConversationId: string;
  text: string;
  to: string;
};

// The stored Identity of the person the sender's Turn acted for. The system
// Identity names nobody.
async function senderActorIdentityId(
  app: Pick<AppContext, "sql">,
  actor: Actor,
): Promise<string | undefined> {
  const id = await findActorIdentityId(app.sql.db(), actor);
  return id === SYSTEM_IDENTITY_ID ? undefined : id;
}

/**
 * The target's input for one message from a top-level agent to another
 * top-level agent. The access check runs on each call. Its id comes from
 * `messageKey`.
 */
export async function topLevelAgentMessageInput(
  app: Pick<AppContext, "sql" | "stores">,
  args: TopLevelAgentMessage,
): Promise<InboundMessage> {
  const [, senderIdentityId] = await Promise.all([
    requireTopLevelAgentAccess(app, args),
    senderActorIdentityId(app, args.senderActor),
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
      ...(senderIdentityId
        ? { senderActorIdentityId: senderIdentityId }
        : undefined),
    },
  };
  return {
    conversationId: args.to,
    createdAtMs: nowMs,
    delivery: "defer",
    inboundMessageId,
    input: {
      // One author per sender, so messages of one sender share a Turn and
      // never join a Turn of watch Events.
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

/**
 * Send one message from a top-level agent to another top-level agent and
 * wake the target. A target that holds automated input holds the message,
 * so once one of two agents reaches the automated-turn limit, they cannot
 * keep each other running. Repeat calls with the same `messageKey` are
 * safe.
 */
export async function enqueueTopLevelAgentMessage(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: TopLevelAgentMessage & {
    queue: ConversationWorkQueue;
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
