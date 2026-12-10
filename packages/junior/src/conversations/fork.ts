import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { juniorConversationEvents } from "@/db/schema";

/**
 * Event key of the agent note that follows a Quick question's inherited
 * history.
 */
export const FORK_NOTE_KEY = "fork:note";

const forkNote = alias(juniorConversationEvents, "fork_note");

/**
 * SQL filter for event rows that a fork did not copy from its source. Forks
 * made before History bases copied the source rows before their note. Usage
 * and cost reports use it, so copied model calls count only in the source.
 */
export function legacyNotCopiedByFork(): SQL {
  return sql`not exists (
    select 1 from ${juniorConversationEvents} as ${sql.identifier("fork_note")}
    where ${forkNote.conversationId} = ${juniorConversationEvents.conversationId}
      and ${forkNote.idempotencyKey} = ${FORK_NOTE_KEY}
      and ${forkNote.seq} > ${juniorConversationEvents.seq}
  )`;
}
