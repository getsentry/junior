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
  threadId: string;
  turnId: string;
  update: AutomatedTurnLimitUpdate | undefined;
}): Promise<AutomatedTurnLimitNotice | undefined> {
  if (!args.update?.reached) {
    return undefined;
  }
  const { app, threadId } = args;
  const pending =
    (await getThreadWorkState({ threadId, state: app.state }))?.messages ?? [];
  if (
    pending.some(
      (message) => isPersonInput(message.source) || readParentMessage(message),
    )
  ) {
    return undefined;
  }
  const nowMs = Date.now();
  await setAutomatedTurnLimit(app, threadId, new Date(nowMs));
  await holdPendingInput(app, threadId, { nowMs });
  return await appendAutomatedTurnLimitNotice(app, {
    threadId,
    nowMs,
    turnId: args.turnId,
  });
}

export async function appendAutomatedTurnLimitNotice(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    threadId: string;
    nowMs: number;
    turnId: string;
  },
): Promise<AutomatedTurnLimitNotice> {
  const thread = await app.stores.conversations.get({
    threadId: args.threadId,
  });
  const notice: AutomatedTurnLimitNotice = {
    childAgent: Boolean(thread?.parentThreadId),
    maxTurns: app.config.bot.automatedTurnLimit.maxTurns,
  };
  const { eventName, version } = automatedTurnLimitNoticeEvent;
  await app.stores.events.append(args.threadId, [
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
