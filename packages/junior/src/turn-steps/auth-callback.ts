// A sign-in link that the core gate sent names its Turn. When the person
// finishes the sign-in, the OAuth callback asks this module to continue that
// Turn: its wait clears, and it runs again from its history with the token.
import { and, eq, inArray } from "drizzle-orm";
import { recordAuthorizationCompleted } from "@/chat/conversations/projection";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { authorizationId } from "@/chat/oauth-authorization";
import type { CoreTurnLink } from "@/chat/oauth-flow";
import type { EngineContext } from "@/core/engine-context";
import { clearWait } from "@/core/turn/wait";
import { juniorTurns } from "@/db/schema";
import { pluginWaitReason } from "./auth-gate";

/**
 * Continues the core Turn of a sign-in link after the callback stored the
 * token. True when the Turn is still open and this person asked for the
 * sign-in in it, so the Turn gives the answer. False when it ended, such as
 * when a newer Turn replaced it or its wait expired, or when the link's user
 * did not ask in it.
 */
export async function resumeSignInTurn(
  ctx: EngineContext,
  { conversationId, turnId }: CoreTurnLink,
  { provider, userId }: { provider: string; userId: string },
): Promise<boolean> {
  const id = authorizationId({ kind: "plugin", provider, sessionId: turnId });
  const requests = await createSqlConversationEventStore(
    ctx.executor,
  ).loadEventsOfType(conversationId, "authorization_requested");
  const asked = requests.some(
    ({ data }) =>
      data.type === "authorization_requested" &&
      data.authorizationId === id &&
      data.turnId === turnId &&
      data.actorId === userId,
  );
  if (!asked) {
    return false;
  }
  const [open] = await ctx.executor
    .db()
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, conversationId),
        eq(juniorTurns.id, turnId),
        inArray(juniorTurns.state, ["queued", "running", "waiting"]),
      ),
    );
  if (!open) {
    return false;
  }
  // Recorded before the wait clears: the resumed Turn can end before a later
  // write, and a completion recorded after its end would show it as working.
  await recordAuthorizationCompleted({
    conversationId,
    kind: "plugin",
    provider,
    actorId: userId,
    authorizationId: id,
  });
  // A Turn still running, before its step asked to wait, keeps the clear, so
  // that step queues instead of waiting.
  await clearWait(ctx, {
    conversationId,
    turnId,
    reason: pluginWaitReason(provider),
  });
  return true;
}
