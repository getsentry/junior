// The engine fixture's reads and writes of stored Conversation state.
import { asc, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { CompactionReplacement } from "@/chat/services/compaction-event";
import { readConversationMetadata } from "@/conversations/metadata/store";
import { juniorConversationEvents, juniorTurnInbox } from "@/db/schema";
import type { ConversationEvent } from "./engine";
import { readUnindexedEventTypes } from "./event-search";

/** The stored-state helpers of an engine fixture's deployed app. */
export function engineStores(app: AppContext) {
  return {
    /** A Conversation's core Turn inputs, oldest first. */
    turnInputs: async (conversationId: string) =>
      await app.sql
        .db()
        .select({
          actorIdentityId: juniorTurnInbox.actorIdentityId,
          groupKey: juniorTurnInbox.groupKey,
          payload: juniorTurnInbox.payload,
          turnId: juniorTurnInbox.turnId,
        })
        .from(juniorTurnInbox)
        .where(eq(juniorTurnInbox.conversationId, conversationId))
        .orderBy(asc(juniorTurnInbox.createdAt)),
    /** A Conversation's stored title and summary. */
    conversationMetadata: async (conversationId: string) =>
      await readConversationMetadata(app.sql.db(), conversationId),
    /** The stored events of a Conversation, oldest first. */
    events: async (conversationId: string): Promise<ConversationEvent[]> =>
      await app.sql
        .db()
        .select({
          type: juniorConversationEvents.type,
          payload: juniorConversationEvents.payload,
        })
        .from(juniorConversationEvents)
        .where(eq(juniorConversationEvents.conversationId, conversationId))
        .orderBy(asc(juniorConversationEvents.seq)),
    /** Types of a Conversation's searchable events that have no lexemes. */
    unindexedEvents: (conversationId: string) =>
      readUnindexedEventTypes(app.sql.db(), conversationId),
    /** Replaces an idle Conversation's History, as idle compaction does. */
    replaceHistory: (
      conversationId: string,
      replacement: CompactionReplacement,
    ) => app.stores.events.replaceHistory(conversationId, replacement),
  };
}
