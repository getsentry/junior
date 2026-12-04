// Outbox rows bound for a Conversation that delivery has not settled: a
// child's update that its Turn's end commit wrote and that is not in the
// parent's inbox yet. Delivery writes the inbox row and settles the outbox
// row in one commit, so an update is always in one of the two places.
import { and, eq, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { juniorTurnOutbox } from "@/db/schema";
import { conversationDestinationKey } from "./destination";

/** Whether an outbox row bound for the Conversation still waits to be sent. */
export async function hasPendingConversationDelivery(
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
          conversationDestinationKey(conversationId),
        ),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * The Conversations whose outbox rows bound for `conversationId` still wait
 * to be sent: child agents whose update is on its way to their parent.
 */
export async function listPendingConversationSenders(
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
          conversationDestinationKey(conversationId),
        ),
      ),
    );
  return new Set(rows.map((row) => row.conversationId));
}
