import type { AppContext } from "@/app/context-types";
import { eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { juniorThreads } from "@/db/schema";

export async function readThreadRoot(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<
  | {
      threadId: string;
      actorIdentityId?: string;
    }
  | undefined
> {
  const root = alias(juniorThreads, "root");
  const [row] = await app.sql
    .db()
    .select({
      threadId: root.threadId,
      actorIdentityId: root.actorIdentityId,
    })
    .from(juniorThreads)
    .innerJoin(
      root,
      eq(
        root.threadId,
        sql`coalesce(${juniorThreads.rootThreadId}, ${juniorThreads.threadId})`,
      ),
    )
    .where(eq(juniorThreads.threadId, threadId))
    .limit(1);
  if (!row) return undefined;
  return {
    threadId: row.threadId,
    ...(row.actorIdentityId
      ? { actorIdentityId: row.actorIdentityId }
      : undefined),
  };
}
