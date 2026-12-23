import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { automatedTurnLimitNoticeEvent } from "@/threads/structured-events";
import { JUNIOR_NATIVE_EVENT_NAMESPACE } from "@/core/history/host-event-types";

export interface AutomatedTurnLimitNotice {
  childAgent: boolean;
  maxTurns: number;
}

export async function appendAutomatedTurnLimitNotice(
  app: Pick<BaseContext, "config"> & Pick<ThreadsContext, "stores">,
  args: {
    threadId: string;
    nowMs: number;
    turnId: string;
  },
): Promise<AutomatedTurnLimitNotice> {
  const thread = await app.stores.threads.get({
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
