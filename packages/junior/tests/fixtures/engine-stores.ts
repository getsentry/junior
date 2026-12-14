// The engine fixture's reads and writes of stored Conversation state.
import { asc, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { CompactionReplacement } from "@/chat/services/compaction-event";
import { readThreadMetadata } from "@/threads/metadata/store";
import { juniorThreadEvents, juniorTurnInbox } from "@/db/schema";
import type { ThreadEvent } from "./engine";
import { readUnindexedEventTypes } from "./event-search";

/** The stored-state helpers of an engine fixture's deployed app. */
export function engineStores(app: AppContext) {
  return {
    /** A Conversation's core Turn inputs, oldest first. */
    turnInputs: async (threadId: string) =>
      await app.sql
        .db()
        .select({
          actorIdentityId: juniorTurnInbox.actorIdentityId,
          groupKey: juniorTurnInbox.groupKey,
          payload: juniorTurnInbox.payload,
          turnId: juniorTurnInbox.turnId,
        })
        .from(juniorTurnInbox)
        .where(eq(juniorTurnInbox.conversationId, threadId))
        .orderBy(asc(juniorTurnInbox.createdAt)),
    /** A Conversation's stored title and summary. */
    conversationMetadata: async (threadId: string) =>
      await readThreadMetadata(app.sql.db(), threadId),
    /** The stored events of a Conversation, oldest first. */
    events: async (threadId: string): Promise<ThreadEvent[]> =>
      await app.sql
        .db()
        .select({
          type: juniorThreadEvents.type,
          payload: juniorThreadEvents.payload,
        })
        .from(juniorThreadEvents)
        .where(eq(juniorThreadEvents.conversationId, threadId))
        .orderBy(asc(juniorThreadEvents.seq)),
    /** Types of a Conversation's searchable events that have no lexemes. */
    unindexedEvents: (threadId: string) =>
      readUnindexedEventTypes(app.sql.db(), threadId),
    /** Replaces an idle Conversation's History, as idle compaction does. */
    replaceHistory: (threadId: string, replacement: CompactionReplacement) =>
      app.stores.events.replaceHistory(threadId, replacement),
  };
}
