import { asc, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { CompactionReplacement } from "@/chat/services/compaction-event";
import { readThreadMetadata } from "@/threads/metadata/store";
import { juniorThreadEvents, juniorTurnInbox } from "@/db/schema";
import type { ThreadEvent } from "./engine";
import { readUnindexedEventTypes } from "./event-search";

export function engineStores(app: AppContext) {
  return {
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
    conversationMetadata: async (conversationId: string) =>
      await readThreadMetadata(app.sql.db(), conversationId),
    events: async (conversationId: string): Promise<ThreadEvent[]> =>
      await app.sql
        .db()
        .select({
          type: juniorThreadEvents.type,
          payload: juniorThreadEvents.payload,
        })
        .from(juniorThreadEvents)
        .where(eq(juniorThreadEvents.conversationId, conversationId))
        .orderBy(asc(juniorThreadEvents.seq)),
    unindexedEvents: (conversationId: string) =>
      readUnindexedEventTypes(app.sql.db(), conversationId),
    replaceHistory: (
      conversationId: string,
      replacement: CompactionReplacement,
    ) => app.stores.events.replaceHistory(conversationId, replacement),
  };
}
