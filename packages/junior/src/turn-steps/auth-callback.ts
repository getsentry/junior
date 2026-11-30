// A sign-in link that the core gate sent names its Turn. When the person
// finishes the sign-in, the OAuth callback asks this module to continue the
// Turn that waits on it: its wait clears, and it runs again from its history
// with the token.
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { mapBounded } from "@/chat/fan-out";
import { recordAuthorizationCompleted } from "@/chat/conversations/projection";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import type { CoreTurnLink } from "@/chat/oauth-flow";
import type { EngineContext } from "@/core/engine-context";
import { clearWait } from "@/core/turn/wait";
import { juniorTurns } from "@/db/schema";
import { pluginWaitReason } from "./auth-gate";

/**
 * After the callback stored the token, continues each of the person's Turns
 * that this sign-in covers: the one that waits on it, and the link's Turn
 * while it still runs. The link's user must have asked in the link's Turn.
 * True when a Turn continues and gives the answer.
 */
export async function resumeSignInTurn(
  ctx: EngineContext,
  { conversationId, turnId }: CoreTurnLink,
  { provider, userId }: { provider: string; userId: string },
): Promise<boolean> {
  const events = await createSqlConversationEventStore(
    ctx.executor,
  ).loadEventsOfType(conversationId, "authorization_requested");
  const requests = events.flatMap(({ data }) =>
    data.type === "authorization_requested" &&
    data.kind === "plugin" &&
    data.provider === provider &&
    data.actorId === userId &&
    data.turnId !== undefined
      ? [data]
      : [],
  );
  if (!requests.some((request) => request.turnId === turnId)) {
    return false;
  }
  const reason = pluginWaitReason(provider, userId);
  const targets = await signInTurns(ctx, { conversationId, turnId }, reason);
  await mapBounded(targets, async (target) => {
    const request = requests
      .filter((request) => request.turnId === target)
      .at(-1);
    if (request) {
      // Recorded before the wait clears: the resumed Turn can end before
      // a later write, and a completion recorded after its end would show
      // it as working.
      await recordAuthorizationCompleted({
        conversationId,
        kind: "plugin",
        provider,
        actorId: userId,
        authorizationId: request.authorizationId,
        ...(request.expiresAtMs === undefined
          ? undefined
          : { expiresAtMs: request.expiresAtMs }),
      });
    }
    // A Turn still running, before its step asked to wait, keeps the
    // clear, so that step queues instead of waiting.
    await clearWait(ctx, { conversationId, turnId: target, reason });
  });
  return targets.length > 0;
}

// The Turn that waits on `reason`, and the link's Turn while it is queued or
// running, such as in the step that asked for the sign-in.
async function signInTurns(
  ctx: EngineContext,
  link: CoreTurnLink,
  reason: string,
): Promise<string[]> {
  const turns = await ctx.executor
    .db()
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, link.conversationId),
        or(
          and(
            eq(juniorTurns.state, "waiting"),
            sql`${juniorTurns.waitReasons} ?| array[${reason}]`,
          ),
          and(
            eq(juniorTurns.id, link.turnId),
            inArray(juniorTurns.state, ["queued", "running"]),
          ),
        ),
      ),
    );
  return turns.map((turn) => turn.id);
}
