import { asc, eq } from "drizzle-orm";
import { expect } from "vitest";
import type { AppContext } from "@/app/context";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";

export async function expectStoredEventWatermark(
  app: AppContext,
  threadId: string,
): Promise<void> {
  const db = app.sql.db();
  const [stored] = await db
    .select({
      lastEventSeq: juniorThreads.lastEventSeq,
      firstEventAt: juniorThreads.firstEventAt,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
  const events = await db
    .select({
      seq: juniorThreadEvents.seq,
      createdAt: juniorThreadEvents.createdAt,
    })
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.threadId, threadId))
    .orderBy(asc(juniorThreadEvents.seq));
  expect(stored).toEqual({
    lastEventSeq: events.at(-1)?.seq ?? null,
    firstEventAt: events[0]?.createdAt ?? null,
  });
}
