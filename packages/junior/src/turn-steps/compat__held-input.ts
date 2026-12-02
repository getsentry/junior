// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Main saves the Events that a stopped Conversation
// holds as a skipped visible message, which the dashboard shows. This writes
// that message for each Event that core placement holds.
import { asc, inArray } from "drizzle-orm";
import { STOPPED_CONVERSATION_SKIP_REASON } from "@/chat/conversations/held-input";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { normalizeConversationText } from "@/chat/services/conversation-memory";
import { juniorTurnInbox } from "@/db/schema";
import { turnInputPayloadSchema } from "./input-payload";
import { compat__personMessageId } from "./compat__message-id";
import { inputSource } from "./input-source";
import type { HostEngineContext } from "./engine-context";

/**
 * Compat: writes the skipped visible message of each newly held input. It
 * has the id that `compat__writeInputsRead` gives the input, so the Turn that
 * later reads it writes nothing, and the message stays skipped, as on main.
 */
export async function compat__writeHeldInputs(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  conversationId: string,
  inputIds: readonly string[],
): Promise<void> {
  if (inputIds.length === 0) {
    return;
  }
  const rows = await executor
    .db()
    .select({
      inputId: juniorTurnInbox.id,
      actorIdentityId: juniorTurnInbox.actorIdentityId,
      payload: juniorTurnInbox.payload,
      sentAt: juniorTurnInbox.sentAt,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(inArray(juniorTurnInbox.id, [...inputIds]))
    // The event store gives seqs in this order, so keep placement's.
    .orderBy(
      asc(juniorTurnInbox.sentAt),
      asc(juniorTurnInbox.createdAt),
      asc(juniorTurnInbox.idempotencyKey),
    );
  await createSqlConversationEventStore(executor, state).append(
    conversationId,
    rows.map((row) => {
      const messageId = compat__personMessageId(row.inputId);
      const { text } = turnInputPayloadSchema.parse(row.payload);
      const source = inputSource(row.source);
      return {
        idempotencyKey: `message:${messageId}`,
        createdAtMs: row.sentAt.getTime(),
        data: {
          type: "message" as const,
          messageId,
          role: "user" as const,
          text: normalizeConversationText(text),
          authorIdentityId: row.actorIdentityId,
          meta: {
            replied: false,
            skippedReason: STOPPED_CONVERSATION_SKIP_REASON,
            // Main's readers, such as the outline, tell Event messages from
            // person messages by these fields.
            ...(source.kind === "event"
              ? {
                  eventType: source.eventType,
                  eventNamespace: source.namespace,
                  eventIdentifier: source.identifier,
                }
              : undefined),
          },
        },
      };
    }),
  );
}
