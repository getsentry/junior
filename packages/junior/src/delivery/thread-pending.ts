import { and, eq, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { juniorTurnOutbox } from "@/db/schema";
import { threadDestinationKey } from "./destination";

export async function hasPendingThreadDelivery(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<boolean> {
  const rows = await app.sql
    .db()
    .select({ one: sql`1` })
    .from(juniorTurnOutbox)
    .where(
      and(
        eq(juniorTurnOutbox.state, "pending"),
        eq(
          juniorTurnOutbox.destinationKey,
          threadDestinationKey(conversationId),
        ),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function listPendingThreadSenders(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<Set<string>> {
  const rows = await app.sql
    .db()
    .selectDistinct({ conversationId: juniorTurnOutbox.conversationId })
    .from(juniorTurnOutbox)
    .where(
      and(
        eq(juniorTurnOutbox.state, "pending"),
        eq(
          juniorTurnOutbox.destinationKey,
          threadDestinationKey(conversationId),
        ),
      ),
    );
  return new Set(rows.map((row) => row.conversationId));
}
