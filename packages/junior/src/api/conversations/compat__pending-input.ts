// Compat: exists only so main's readers keep working; delete the mailbox
// read once they read `junior_turns`. The pending messages are the person
// messages that no Turn has read: main's mailbox holds them, and core's are
// the inputs that no history event has read. Both engines can hold some
// after a flip of the configured engine.
import type { AppContext } from "@/app/context-types";
import {
  getConversation,
  type InboundMessage,
} from "@/chat/task-execution/store";
import { findUnreadInputsWhere } from "@/core/turn/inbox";
import { compat__personInputMessages } from "@/turn-steps/compat__person-input-messages";

/** Compat: the person messages of a Conversation that no Turn has read. */
export async function compat__pendingInboundMessages(
  app: Pick<AppContext, "config" | "sql" | "state">,
  conversationId: string,
): Promise<InboundMessage[]> {
  const work = await getConversation({ state: app.state, conversationId });
  // Oldest first across both engines, as main orders its mailbox.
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
