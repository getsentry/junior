import type { CodeChangeInput } from "@sentry/junior-plugin-api";
import { recordCodeChange } from "@/chat/code/store";
import { asc, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { CompactionReplacement } from "@/chat/services/compaction-event";
import { readThreadMetadata } from "@/threads/metadata/store";
import { juniorThreadEvents, juniorTurnInbox } from "@/db/schema";
import type { ThreadEvent } from "./engine";
import { readUnindexedEventTypes } from "./event-search";

export function engineStores(app: AppContext) {
  return {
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
        .where(eq(juniorTurnInbox.threadId, threadId))
        .orderBy(asc(juniorTurnInbox.createdAt)),
    threadMetadata: async (threadId: string) =>
      await readThreadMetadata(app.sql.db(), threadId),
    events: async (threadId: string): Promise<ThreadEvent[]> =>
      await app.sql
        .db()
        .select({
          type: juniorThreadEvents.type,
          payload: juniorThreadEvents.payload,
        })
        .from(juniorThreadEvents)
        .where(eq(juniorThreadEvents.threadId, threadId))
        .orderBy(asc(juniorThreadEvents.seq)),
    unindexedEvents: (threadId: string) =>
      readUnindexedEventTypes(app.sql.db(), threadId),
    replaceHistory: (threadId: string, replacement: CompactionReplacement) =>
      app.stores.events.replaceHistory(threadId, replacement),
    recordCodeChange: (provider: string, input: CodeChangeInput) =>
      recordCodeChange(app.sql.db(), provider, input),
  };
}
