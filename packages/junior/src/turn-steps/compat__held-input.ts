// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Main saves the Events that a stopped Conversation
// holds as a skipped visible message, which the dashboard shows. This writes
// that message for each Event that core placement holds.
import { asc, inArray } from "drizzle-orm";
import * as z from "zod";
import { STOPPED_CONVERSATION_SKIP_REASON } from "@/chat/conversations/held-input";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { normalizeConversationText } from "@/chat/services/conversation-memory";
import { juniorTurnInbox } from "@/db/schema";
import { turnInputPayloadSchema } from "./input-payload";
import { compat__personMessageId } from "./compat__message-id";
import type { HostEngineContext } from "./engine-context";
import { inputSource } from "./input-source";

const heldMessageMetaSchema = z.record(z.string(), z.unknown());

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
      return {
        idempotencyKey: `message:${messageId}`,
        createdAtMs: row.sentAt.getTime(),
        data: {
          type: "message" as const,
          messageId,
          role: "user" as const,
          text: normalizeConversationText(payload.text),
          authorIdentityId: row.actorIdentityId,
          // Only Events are held, and ingress gives each one main's meta.
          meta: payload.compat__heldMessageMeta
            ? heldMessageMetaSchema.parse(payload.compat__heldMessageMeta)
            : legacyHeldMessageMeta(row.source),
        },
      };
    }),
  );
}

// The meta of an Event that ingress saved before it stored main's meta, as
// core wrote it then. Delete it once no such inbox row waits.
function legacyHeldMessageMeta(
  rowSource: Parameters<typeof inputSource>[0],
): Record<string, unknown> {
  const source = inputSource(rowSource);
  return {
    replied: false,
    skippedReason: STOPPED_CONVERSATION_SKIP_REASON,
    ...(source.kind === "event"
      ? {
          eventType: source.eventType,
          eventNamespace: source.namespace,
          eventIdentifier: source.identifier,
        }
      : undefined),
  };
}
