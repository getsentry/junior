// The stop state of a child agent on the core Turn engine, as main's stop
// reads it from the mailbox: the work that a stop of the child cuts, and the
// child's updates that wait in its parent's inbox.
import type { Actor } from "@sentry/junior-plugin-api";
import { and, inArray, isNotNull, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { parentResultActor } from "@/chat/conversations/kind-behavior";
import { getConversationStoppedAtMs } from "@/chat/conversations/stop-state";
import {
  findSourcedWaitingInputs,
  findUnreadInputsWhere,
} from "@/core/turn/inbox";
import { dropWaitingInputsWhere } from "@/core/turn/schedule";
import { findOpenTurns } from "@/core/turn/state";
import { juniorTurnInbox } from "@/db/schema";
import { turnInputPayloadSchema } from "./input-payload";
import { inputSource } from "./input-source";
import { findTurnRequester } from "./requester";

/**
 * The Actor of the work that a stop of a core Conversation cuts: its open
 * Turn's requester, else its first waiting parent message's sender, else the
 * Event system Actor. Undefined when it has no open Turn and no waiting
 * input that an earlier stop has not cut, so the stop cuts nothing.
 */
export async function findCutWorkActor(
  app: Pick<AppContext, "config" | "sql">,
  conversationId: string,
): Promise<Actor | undefined> {
  const executor = app.sql;
  const [turn] = await findOpenTurns({ executor }, conversationId);
  if (turn) {
    const { requester } = await findTurnRequester(
      { app, executor },
      { conversationId, turnId: turn.turnId },
    );
    return parentResultActor(requester.payload.actor, requester.source.kind);
  }
  // A saved stop already cut each waiting Event, which placement drops, as
  // main's saved stop keeps a later stop from reporting the same work.
  const stopped =
    (await getConversationStoppedAtMs(app, conversationId)) !== undefined;
  const waiting = (
    await findSourcedWaitingInputs({ executor }, conversationId)
  ).filter((input) => !stopped || inputSource(input.source).kind !== "event");
  if (waiting.length === 0) {
    return undefined;
  }
  const parentMessage = waiting.find(
    (input) => inputSource(input.source).kind === "parent_message",
  );
  return parentMessage
    ? turnInputPayloadSchema.parse(parentMessage.payload).actor
    : EVENT_SYSTEM_ACTOR;
}

// The inputs that a child agent's update wrote, by its sender.
const agentUpdateSender = sql`${juniorTurnInbox.payload} -> 'agentUpdate' ->> 'senderConversationId'`;

/** A child agent's update that no Turn of its parent has read yet. */
type UnreadAgentUpdate = {
  senderConversationId: string;
  sentAtMs: number;
  /** It reports the sender's stop. */
  stopped: boolean;
};

/**
 * Finds the updates of child agents that a core Conversation has not read,
 * oldest first, also one that a Turn took and has not read yet.
 */
export async function findUnreadAgentUpdates(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<UnreadAgentUpdate[]> {
  const inputs = await findUnreadInputsWhere(
    { executor: app.sql },
    conversationId,
    isNotNull(agentUpdateSender),
  );
  return inputs.flatMap(({ payload, sentAt }) => {
    const update = turnInputPayloadSchema.parse(payload).agentUpdate;
    return update
      ? [
          {
            senderConversationId: update.senderConversationId,
            sentAtMs: sentAt.getTime(),
            stopped: update.stopped === true,
          },
        ]
      : [];
  });
}

/**
 * Drops the waiting updates that the stopped `senderIds` sent a core
 * Conversation, but keeps the update that reports a stop.
 */
export async function dropWaitingAgentUpdates(
  app: Pick<AppContext, "sql">,
  conversationId: string,
  senderIds: readonly string[],
): Promise<void> {
  await dropWaitingInputsWhere(
    { executor: app.sql },
    conversationId,
    and(
      inArray(agentUpdateSender, [...senderIds]),
      sql`(${juniorTurnInbox.payload} -> 'agentUpdate' -> 'stopped') is null`,
    )!,
  );
}
