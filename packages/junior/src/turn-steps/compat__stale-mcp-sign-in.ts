// Compat: delete it with main's one sign-in slot per Conversation. Main's
// restore skips the MCP provider in that slot (chat/agent/tools.ts:697-711),
// which only the waiting Turn's end or a newer sign-in request clears, so it
// stays after the link expires or the Turn is superseded. Core ends the wait
// at `wait_until`, so this reads the slot from the sign-in events.
import { eq } from "drizzle-orm";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorTurns } from "@/db/schema";
import type { TurnContextDeps } from "./turn-context";

// The Turn ends that do not clear main's slot.
const SLOT_KEEPING_ENDS = new Set(["wait_expired", "superseded"]);

/** Compat: the MCP provider in main's slot that no Turn waits on now. */
export async function compat__staleMcpSignInProvider(
  { app, executor }: TurnContextDeps,
  turn: Pick<ClaimedTurn, "conversationId">,
): Promise<string | undefined> {
  const store = createSqlConversationEventStore(executor, app.state);
  const [requested, completed] = await Promise.all([
    store.loadEventsOfType(turn.conversationId, "authorization_requested"),
    store.loadEventsOfType(turn.conversationId, "authorization_completed"),
  ]);
  // Main's slot holds the newest request of any kind.
  const newest = requested.at(-1);
  if (
    newest?.data.type !== "authorization_requested" ||
    newest.data.kind !== "mcp" ||
    !newest.data.turnId
  ) {
    return undefined;
  }
  const { authorizationId, provider, turnId } = newest.data;
  const signedIn = completed.some(
    ({ data, seq }) =>
      data.type === "authorization_completed" &&
      data.authorizationId === authorizationId &&
      seq > newest.seq,
  );
  if (signedIn) return undefined;
  const [ended] = await executor
    .db()
    .select({ state: juniorTurns.state, endReason: juniorTurns.endReason })
    .from(juniorTurns)
    .where(eq(juniorTurns.id, turnId));
  return ended?.state === "cancelled" &&
    ended.endReason !== null &&
    SLOT_KEEPING_ENDS.has(ended.endReason)
    ? provider
    : undefined;
}
