/**
 * The hold at the automated-turn limit (`design/conversation-status.md`
 * `turn-limit`). Core records the notice as a transcript event. The
 * dashboard renders the event. Slack renders it in
 * `chat/slack/automated-turn-limit-notice.ts`.
 */
import type { AppContext } from "@/app/context-types";
import { readParentMessage } from "@/chat/child-agents/parent-message-input";
import { isPersonInput } from "@/chat/conversations/kind-behavior";
import { holdPendingInput } from "@/chat/conversations/session-stop";
import { setAutomatedTurnLimit } from "@/chat/conversations/stop-state";
import {
  automatedTurnLimitNoticeEvent,
  JUNIOR_NATIVE_EVENT_NAMESPACE,
} from "@/chat/conversations/structured-events";
import type { AutomatedTurnLimitUpdate } from "@/chat/services/automated-turn-limit";
import { getConversationWorkState } from "@/chat/task-execution/store";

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
  await setAutomatedTurnLimit(app, conversationId, new Date(nowMs));
  await holdPendingInput(app, conversationId, { nowMs });
  return await appendAutomatedTurnLimitNotice(app, {
    conversationId,
    maxTurns: args.maxTurns,
    nowMs,
    turnId: args.turnId,
  });
}

/** Record the limit notice of the Turn that reached the limit. */
export async function appendAutomatedTurnLimitNotice(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    maxTurns: number;
    nowMs: number;
    turnId: string;
  },
): Promise<AutomatedTurnLimitNotice> {
  const conversation = await app.stores.conversations.get({
    conversationId: args.conversationId,
  });
  const notice: AutomatedTurnLimitNotice = {
    childAgent: Boolean(conversation?.parentConversationId),
    maxTurns: args.maxTurns,
  };
  const { eventName, version } = automatedTurnLimitNoticeEvent;
  await app.stores.events.append(args.conversationId, [
    {
      createdAtMs: args.nowMs,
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
