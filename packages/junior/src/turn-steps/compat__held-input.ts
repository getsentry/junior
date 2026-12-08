// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Main saves the Events that a stopped Conversation
// holds as a skipped visible message, which the dashboard shows. This writes
// that message for each Event that core placement holds.
import { asc, inArray } from "drizzle-orm";
import * as z from "zod";
import { createSqlConversationEventStore } from "@/conversations/sql/history";
import type { ConversationMessage } from "@/chat/state/conversation";
import { normalizeConversationText } from "@/chat/services/conversation-memory";
import { juniorTurnInbox } from "@/db/schema";
import { turnInputPayloadSchema } from "./input-payload";
import { compat__personMessageId } from "./compat__message-id";
import type { HostEngineContext } from "./engine-context";

const heldMessageMetaSchema = z.record(z.string(), z.unknown());

const KEPT_AS_NOTE = "compat__keptAsNote";

/**
 * Compat: whether core also keeps this held message's input as a Conversation
 * note, which main's next Turn shows too after a flip from core.
 */
export function compat__keptAsNote({
  meta,
}: Pick<ConversationMessage, "meta">): boolean {
  return (
    meta !== undefined && KEPT_AS_NOTE in meta && meta[KEPT_AS_NOTE] === true
  );
}

/**
 * Compat: writes the skipped visible message of each held input, which main's
 * readers show. Its id is the one `compat__writeInputMessages` gives the input.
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
      const messageId = compat__personMessageId(row);
      const payload = turnInputPayloadSchema.parse(row.payload);
      const authorIdentityId = payload.compat__message
        ? payload.compat__message.authorIdentityId
        : row.actorIdentityId;
      return {
        idempotencyKey: `message:${messageId}`,
        createdAtMs: row.sentAt.getTime(),
        data: {
          type: "message" as const,
          messageId,
          role: "user" as const,
          text: normalizeConversationText(payload.text),
          ...(authorIdentityId ? { authorIdentityId } : undefined),
          // Only Events are held, and ingress gives each one main's meta.
          meta: {
            ...heldMessageMetaSchema.parse(payload.compat__heldMessageMeta),
            [KEPT_AS_NOTE]: true,
          },
        },
      };
    }),
  );
}
