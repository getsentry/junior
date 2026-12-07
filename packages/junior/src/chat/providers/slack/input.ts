import type { AppContext } from "@/app/context-types";
import type { Message } from "chat";
import type { AgentSteeringMessage } from "@/chat/agent/types";
import { createActor, parseActorUserId } from "@/chat/actor";
import {
  instructionProvenanceFor,
  type ConversationMessageProvenance,
} from "@/chat/conversations/provenance";
import {
  commitMessages,
  loadConversationProjection,
} from "@/chat/conversations/projection";
import type { PiMessage } from "@/core/model/pi-messages";
import type { QueuedTurnMessage } from "@/chat/runtime/turn-input";
import { getMessageTimestamp } from "@/chat/slack/message/identity";
import { getMessageActorIdentity } from "@/chat/services/message-actor-identity";
import { acquireActiveLock } from "@/chat/state/locks";
import { withoutSavedSteeringMessages } from "@/chat/agent/prompt";

/** Return the actor stored with one inbound Slack message. */
export function inboundMessageActor(
  queued: QueuedTurnMessage,
): AgentSteeringMessage["actor"] {
  const actor = getMessageActorIdentity(queued.message);
  const authorId =
    actor?.userId ?? parseActorUserId(queued.message.author.userId);
  const authorName = actor?.fullName ?? actor?.userName;
  const slackTs = getMessageTimestamp(queued.message);
  return {
    ...(authorId ? { authorId } : undefined),
    ...(authorName ? { authorName } : undefined),
    ...(slackTs ? { slackTs } : undefined),
  };
}

/** Return the authority stored with one inbound Slack message. */
export function inboundMessageProvenance(
  queued: QueuedTurnMessage,
  teamId: string,
): ConversationMessageProvenance {
  const identity = getMessageActorIdentity(queued.message);
  const author =
    identity && "platform" in identity
      ? identity
      : createActor(
          { userId: parseActorUserId(queued.message.author.userId) },
          {
            platform: "slack",
            teamId,
            userId: parseActorUserId(queued.message.author.userId),
          },
        );
  return instructionProvenanceFor(author);
}

/** Collect attachments from the current Slack message and its batch. */
export function collectAttachments(
  message: Message,
  batchedMessages?: QueuedTurnMessage[],
): Message["attachments"] {
  return [
    ...(batchedMessages ?? []).flatMap((queued) => queued.message.attachments),
    ...message.attachments,
  ];
}

/**
 * Save each steering message once. Return false when a resumed Run is active
 * so the mailbox delivery stays pending.
 */
export async function saveSteeringMessages(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    messages: Array<{
      message: PiMessage;
      provenance: ConversationMessageProvenance;
    }>;
  },
): Promise<boolean> {
  if (args.messages.length === 0) {
    return true;
  }
  const state = app.state;
  await state.connect();
  const lock = await acquireActiveLock(state, args.conversationId);
  if (!lock) {
    return false;
  }
  try {
    const projection = await loadConversationProjection(app, {
      conversationId: args.conversationId,
    });
    const missing = withoutSavedSteeringMessages(
      projection.messages,
      args.messages,
      (entry) => entry.message,
    );
    if (missing.length === 0) {
      return true;
    }
    await commitMessages(app, {
      conversationId: args.conversationId,
      messages: [
        ...projection.messages,
        ...missing.map((entry) => entry.message),
      ],
      provenance: [
        ...projection.provenance,
        ...missing.map((entry) => entry.provenance),
      ],
    });
    return true;
  } finally {
    await state.releaseLock(lock);
  }
}
