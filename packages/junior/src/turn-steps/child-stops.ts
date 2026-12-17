import type { Actor } from "@sentry/junior-plugin-api";
import { and, inArray, isNotNull, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { parentResultActor } from "@/threads/kind-behavior";
import { getThreadStoppedAtMs } from "@/threads/stop-state";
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

export async function findCutWorkActor(
  app: Pick<AppContext, "config" | "sql">,
  threadId: string,
): Promise<Actor | undefined> {
  const executor = app.sql;
  const [turn] = await findOpenTurns({ executor }, threadId);
  if (turn) {
    const { requester } = await findTurnRequester(
      { app, executor },
      { threadId, turnId: turn.turnId },
    );
    return parentResultActor(requester.payload.actor, requester.source.kind);
  }
  const stopped = (await getThreadStoppedAtMs(app, threadId)) !== undefined;
  const waiting = (
    await findSourcedWaitingInputs({ executor }, threadId)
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

// TODO(dcramer): Read only senderThreadId when no stored input has Conversation keys.
const agentUpdateSender = sql`coalesce(${juniorTurnInbox.payload} -> 'agentUpdate' ->> 'senderThreadId', ${juniorTurnInbox.payload} -> 'agentUpdate' ->> 'senderConversationId')`;

type UnreadAgentUpdate = {
  senderThreadId: string;
  sentAtMs: number;
  stopped: boolean;
};

export async function findUnreadAgentUpdates(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<UnreadAgentUpdate[]> {
  const inputs = await findUnreadInputsWhere(
    { executor: app.sql },
    threadId,
    isNotNull(agentUpdateSender),
  );
  return inputs.flatMap(({ payload, sentAt }) => {
    const update = turnInputPayloadSchema.parse(payload).agentUpdate;
    return update
      ? [
          {
            senderThreadId: update.senderThreadId,
            sentAtMs: sentAt.getTime(),
            stopped: update.stopped === true,
          },
        ]
      : [];
  });
}

export async function dropWaitingAgentUpdates(
  app: Pick<AppContext, "sql">,
  threadId: string,
  senderIds: readonly string[],
): Promise<void> {
  await dropWaitingInputsWhere(
    { executor: app.sql },
    threadId,
    and(
      inArray(agentUpdateSender, [...senderIds]),
      sql`(${juniorTurnInbox.payload} -> 'agentUpdate' -> 'stopped') is null`,
    )!,
  );
}
