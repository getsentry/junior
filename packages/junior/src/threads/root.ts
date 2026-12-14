import type { AppContext } from "@/app/context-types";
import { eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { juniorThreads } from "@/db/schema";

/**
 * Read the root Conversation of a Conversation tree and its root Actor
 * Identity id. A root is its own root. A child stores no root Actor of its
 * own that counts, so this reads the root row.
 */
export async function readThreadRoot(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<
  | {
      conversationId: string;
      actorIdentityId?: string;
    }
  | undefined
> {
  const root = alias(juniorThreads, "root");
  const [row] = await app.sql
    .db()
    .select({
      conversationId: root.conversationId,
      actorIdentityId: root.actorIdentityId,
    })
    .from(juniorThreads)
    .innerJoin(
      root,
      eq(
        root.conversationId,
        sql`coalesce(${juniorThreads.rootConversationId}, ${juniorThreads.conversationId})`,
      ),
    )
    .where(eq(juniorThreads.conversationId, conversationId))
    .limit(1);
  if (!row) return undefined;
  return {
    conversationId: row.conversationId,
    ...(row.actorIdentityId
      ? { actorIdentityId: row.actorIdentityId }
      : undefined),
  };
}
