import { eq } from "drizzle-orm";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorTurns } from "@/db/schema";
import { readsFirstTurnInputs } from "./requester";
import type { TurnContextDeps } from "./turn-context";

const SLOT_KEEPING_ENDS = new Set(["wait_expired", "superseded"]);

export async function compat__staleMcpSignInProvider(
  { app, executor }: TurnContextDeps,
  turn: Pick<ClaimedTurn, "conversationId" | "turnId">,
  inputs: readonly unknown[],
): Promise<string | undefined> {
  const store = createSqlThreadEventStore(executor, app.state);
  const [requested, completed] = await Promise.all([
    store.loadEventsOfType(turn.conversationId, "authorization_requested"),
    store.loadEventsOfType(turn.conversationId, "authorization_completed"),
  ]);
  const newest = requested.at(-1);
  if (
    newest?.data.type !== "authorization_requested" ||
    newest.data.kind !== "mcp" ||
    !newest.data.turnId
  ) {
    return undefined;
  }
  const { authorizationId, provider, turnId } = newest.data;
  if (turnId === turn.turnId) {
    return (await readsFirstTurnInputs({ executor }, turn, inputs))
      ? provider
      : undefined;
  }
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
