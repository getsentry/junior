import type { AppContext } from "@/app/context-types";
import { readParentMessage } from "@/chat/child-agents/parent-message-input";
import { isPersonInput } from "@/threads/kind-behavior";
import { holdPendingInput } from "@/threads/session-stop";
import { setAutomatedTurnLimit } from "@/threads/stop-state";
import {
  automatedTurnLimitNoticeEvent,
  JUNIOR_NATIVE_EVENT_NAMESPACE,
} from "@/threads/structured-events";
import type { AutomatedTurnLimitUpdate } from "@/chat/services/automated-turn-limit";
import { getThreadWorkState } from "@/chat/task-execution/store";

export interface AutomatedTurnLimitNotice {
  childAgent: boolean;
  maxTurns: number;
}

export async function holdAtAutomatedTurnLimit(args: {
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">;
  conversationId: string;
  turnId: string;
  update: AutomatedTurnLimitUpdate | undefined;
}): Promise<AutomatedTurnLimitNotice | undefined> {
  if (!args.update?.reached) {
    return undefined;
  }
  const { app, conversationId } = args;
  const pending =
    (await getThreadWorkState({ conversationId, state: app.state }))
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
    nowMs,
    turnId: args.turnId,
  });
}

export async function appendAutomatedTurnLimitNotice(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    nowMs: number;
    turnId: string;
  },
): Promise<AutomatedTurnLimitNotice> {
  const conversation = await app.stores.conversations.get({
    conversationId: args.conversationId,
  });
  const notice: AutomatedTurnLimitNotice = {
    childAgent: Boolean(conversation?.parentConversationId),
    maxTurns: app.config.bot.automatedTurnLimit.maxTurns,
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
