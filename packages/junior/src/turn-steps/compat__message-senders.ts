// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Main reads the child and Turn that sent an input from
// its mailbox state. A core input keeps them in its inbox row's payload.
import { inArray } from "drizzle-orm";
import type { InboundMessageSenders } from "@/chat/task-execution/message-sender";
import type { EngineContext } from "@/core/engine-context";
import { AGENT_UPDATE_EVENT_TYPE } from "@/chat/child-agents/result-event-type";
import { juniorTurnInbox } from "@/db/schema";
import { compat__personMessageInputId } from "./compat__message-id";
import { turnInputPayloadSchema } from "./input-payload";
import { inputSource } from "./input-source";

/**
 * The sender of each core input among main's visible message ids, in main's
 * `messageSenders` shape. As on main, only a child's result has one, not a
 * child's message.
 */
export async function compat__inputMessageSenders(
  { executor }: Pick<EngineContext, "executor">,
  messageIds: readonly string[],
): Promise<InboundMessageSenders> {
  const inputIds = new Map(
    messageIds.flatMap((messageId) => {
      const inputId = compat__personMessageInputId(messageId);
      return inputId ? [[inputId, messageId] as const] : [];
    }),
  );
  if (inputIds.size === 0) return {};
  const rows = await executor
    .db()
    .select({
      id: juniorTurnInbox.id,
      payload: juniorTurnInbox.payload,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(inArray(juniorTurnInbox.id, [...inputIds.keys()]));
  const senders: InboundMessageSenders = {};
  for (const row of rows) {
    const update = turnInputPayloadSchema.parse(row.payload).agentUpdate;
    const source = inputSource(row.source);
    const messageId = inputIds.get(row.id);
    if (
      messageId &&
      update &&
      source.kind === "event" &&
      source.eventType === AGENT_UPDATE_EVENT_TYPE
    ) {
      senders[messageId] = {
        conversationId: update.senderConversationId,
        turnId: update.senderTurnId,
      };
    }
  }
  return senders;
}
