/**
 * The hold at the automated-turn limit (`design/conversation-status.md`
 * `turn-limit`). Core records the notice as a transcript event. The
 * dashboard renders the event. Slack renders it in
 * `chat/slack/automated-turn-limit-notice.ts`.
 */
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { readParentMessage } from "@/chat/child-agents/parent-message-input";
import { isPersonInput } from "@/chat/conversations/kind-behavior";
import { holdPendingInput } from "@/chat/conversations/session-stop";
import { nextDetailVersion } from "@/chat/conversations/sql/detail-version";
import { setConversationStatus } from "@/chat/conversations/sql/stored-status";
import {
  automatedTurnLimitNoticeEvent,
  JUNIOR_NATIVE_EVENT_NAMESPACE,
} from "@/chat/conversations/structured-events";
import type { AutomatedTurnLimitUpdate } from "@/chat/services/automated-turn-limit";
import { getConversationWorkState } from "@/chat/task-execution/store";
import { juniorConversations } from "@/db/schema";

/** The facts of the limit notice. */
export interface AutomatedTurnLimitNotice {
  childAgent: boolean;
  maxTurns: number;
}

/**
 * Hold this Conversation's automated input after a Turn reaches the limit,
 * set `needs_input`, and record the notice. Its child agents keep running.
 * Return the notice for the caller's surface, or undefined when nothing
 * holds: new work that already waits ends the loop by itself.
 */
export async function holdAtAutomatedTurnLimit(args: {
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">;
  conversationId: string;
  maxTurns: number;
  /** The Turn that reached the limit. */
  turnId: string;
  update: AutomatedTurnLimitUpdate | undefined;
}): Promise<AutomatedTurnLimitNotice | undefined> {
  if (!args.update?.reached) {
    return undefined;
  }
  const { app, conversationId } = args;
  const pending =
    (await getConversationWorkState({ conversationId, state: app.state }))
      ?.messages ?? [];
  if (
    pending.some(
      (message) => isPersonInput(message.source) || readParentMessage(message),
    )
  ) {
    return undefined;
  }
  const nowMs = Date.now();
  await app.sql.transaction(async () => {
    // The executor's transaction nests as a savepoint inside a caller's
    // lock. A Drizzle transaction would commit the caller's.
    const tx = app.sql.db();
    await tx
      .update(juniorConversations)
      .set({
        automatedTurnLimitAt: new Date(nowMs),
        detailVersion: nextDetailVersion,
      })
      .where(eq(juniorConversations.conversationId, conversationId));
    await setConversationStatus(tx, [conversationId], {
      status: "needs_input",
    });
  });
  await holdPendingInput(app, conversationId, { nowMs });
  const conversation = await app.stores.conversations.get({ conversationId });
  const notice: AutomatedTurnLimitNotice = {
    childAgent: Boolean(conversation?.parentConversationId),
    maxTurns: args.maxTurns,
  };
  const { eventName, version } = automatedTurnLimitNoticeEvent;
  await app.stores.events.append(conversationId, [
    {
      createdAtMs: nowMs,
      idempotencyKey: `native:${JUNIOR_NATIVE_EVENT_NAMESPACE}:${eventName}:${args.turnId}`,
      data: {
        type: "structured_event",
        namespace: JUNIOR_NATIVE_EVENT_NAMESPACE,
        name: eventName,
        version,
        turnId: args.turnId,
        content: automatedTurnLimitNoticeEvent.parse(notice),
      },
    },
  ]);
  return notice;
}
