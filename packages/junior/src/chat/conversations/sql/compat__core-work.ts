// Compat: exists only while main's Turn engine can run beside core; delete it
// with main's mailbox. After a flip of `JUNIOR_TURN_ENGINE`, one engine's
// work can end while the other's still runs.
import { and, eq, inArray } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";
import { coreInputWaitsWhere } from "./status";

/**
 * Whether core has an open Turn or an input that waits for one. Main's work
 * that ends with no Turn end keeps `working` while it does.
 */
export async function compat__coreWorkOpen(
  db: JuniorDatabase,
  conversationId: string,
): Promise<boolean> {
  const [openTurn] = await db
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, conversationId),
        inArray(juniorTurns.state, ["queued", "running", "waiting"]),
      ),
    )
    .limit(1);
  if (openTurn) return true;
  const [waiting] = await db
    .select({ id: juniorTurnInbox.id })
    .from(juniorTurnInbox)
    .where(coreInputWaitsWhere(conversationId))
    .limit(1);
  return waiting !== undefined;
}
