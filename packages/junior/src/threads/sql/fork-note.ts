import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { juniorThreadEvents } from "@/db/schema";

export const FORK_NOTE_KEY = "fork:note";

const forkNote = alias(juniorThreadEvents, "fork_note");

export function legacyNotCopiedByFork(): SQL {
  return sql`not exists (
    select 1 from ${juniorThreadEvents} as ${sql.identifier("fork_note")}
    where ${forkNote.threadId} = ${juniorThreadEvents.threadId}
      and ${forkNote.idempotencyKey} = ${FORK_NOTE_KEY}
      and ${forkNote.seq} > ${juniorThreadEvents.seq}
  )`;
}
