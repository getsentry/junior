import type { AppContext } from "@/app/context-types";
// A sign-in link that the core gate sent names its Turn. When the person
// finishes the sign-in, the OAuth callback asks this module to continue the
// Turn that waits on it: its wait clears, and it runs again from its history
// with the token.
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { mapBounded } from "@/chat/fan-out";
import { recordAuthorizationCompleted } from "@/chat/conversations/projection";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import type { CoreTurnLink } from "@/chat/oauth-flow";
import { clearWait } from "@/core/turn/wait";
import { juniorTurns } from "@/db/schema";
import { pluginWaitReason } from "./auth-gate";
import type { HostEngineContext } from "./engine-context";

/**
 * After the callback stored the token, continues each of the person's Turns
 * that this sign-in covers: those that wait on it, and those still running,
 * such as one in the step that asked for it. The link's user must have asked
 * in the link's Turn. True when a Turn continues and gives the answer.
 */
export async function resumeSignInTurn(
  app: Pick<AppContext, "stores">,
  ctx: HostEngineContext,
  { conversationId, turnId }: CoreTurnLink,
  { provider, userId }: { provider: string; userId: string },
): Promise<boolean> {
  const events = await createSqlConversationEventStore(
    ctx.executor,
    ctx.state,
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
  const targets = await signInTurns(
    ctx,
    conversationId,
    reason,
    requests.map((request) => request.turnId!),
  );
  // Recorded before the wait clears: a resumed Turn can end before a later
  // write, and a completion recorded after its end would show it as working.
  await mapBounded(targets, async (target) => {
    const request = requests
      .filter((request) => request.turnId === target)
      .at(-1)!;
    await recordAuthorizationCompleted(app, {
      conversationId,
      kind: "plugin",
      provider,
      actorId: userId,
      authorizationId: request.authorizationId,
      ...(request.expiresAtMs === undefined
        ? undefined
        : { expiresAtMs: request.expiresAtMs }),
    });
  });
  // The reason names this person, so the clear reaches every open Turn of
  // the Conversation: a waiter queues, and a step in flight that asks to
  // wait on it queues instead.
  await clearWait(ctx, { conversationId, reason });
  return targets.length > 0;
}

// The Turns with this person's request that wait on `reason`, or are queued
// or running, such as in the step that asked for the sign-in.
async function signInTurns(
  ctx: HostEngineContext,
  conversationId: string,
  reason: string,
  requestTurnIds: string[],
): Promise<string[]> {
  const turns = await ctx.executor
    .db()
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, conversationId),
        inArray(juniorTurns.id, requestTurnIds),
        or(
          and(
            eq(juniorTurns.state, "waiting"),
            sql`${juniorTurns.waitReasons} ?| array[${reason}]`,
          ),
          inArray(juniorTurns.state, ["queued", "running"]),
        ),
      ),
    );
  return turns.map((turn) => turn.id);
}
