import type { AppContext } from "@/app/context-types";
import { getThread, type InboundMessage } from "@/chat/task-execution/store";
import { findUnreadInputsWhere } from "@/core/turn/inbox";
import { compat__personInputMessages } from "@/turn-steps/compat__person-input-messages";

export async function compat__pendingInboundMessages(
  app: Pick<AppContext, "config" | "sql" | "state">,
  conversationId: string,
): Promise<InboundMessage[]> {
  const work = await getThread({ state: app.state, conversationId });
  const pending = [
    ...(work?.execution.pendingMessages ?? []),
    ...compat__personInputMessages(
      conversationId,
      await findUnreadInputsWhere({ executor: app.sql }, conversationId),
    ),
  ];
  return pending.sort(
    (left, right) =>
      left.createdAtMs - right.createdAtMs ||
      left.receivedAtMs - right.receivedAtMs,
  );
}
