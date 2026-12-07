// A sign-in link that the core gate sent names its Turn. When the person
// finishes the sign-in, the OAuth callback asks this module to continue the
// Turn that waits on it: its wait clears, and it runs again from its history
// with the token.
import type { AppContext } from "@/app/context-types";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { mapBounded } from "@/core/fan-out";
import type { AuthorizationKind } from "@/chat/conversations/history";
import { recordAuthorizationCompleted } from "@/chat/conversations/projection";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import type { CoreTurnLink } from "@/chat/oauth-flow";
import { clearWait } from "@/core/turn/wait";
import { juniorTurns } from "@/db/schema";
import { signInWaitReason } from "./auth-gate";
import type { HostEngineContext } from "./engine-context";

/** The sign-in that a callback finished, and the person who signed in. */
export type SignInTarget = {
  kind: AuthorizationKind;
  provider: string;
  userId: string;
  /** An MCP link's attempt, which a newer attempt replaces. */
  authSessionId?: string;
};

/**
 * How a sign-in relates to the Turn that its link names. `waiting`: one of
 * the person's Turns that it covers waits on it or still runs. `ended`: none
 * does, such as after a stop, and the sign-in only saves the credential.
 * `expired`: the link's Turn never asked, or a newer link replaced this one.
 */
export type SignInAttempt = "waiting" | "ended" | "expired";

/** Reads how the sign-in relates to its Turn, before or after it is saved. */
export async function readSignInAttempt(
  ctx: HostEngineContext,
  link: CoreTurnLink,
  target: SignInTarget,
): Promise<SignInAttempt> {
  return (await readSignIn(ctx, link, target)).attempt;
}

/**
 * After the callback stored the token, continues each of the person's Turns
 * that this sign-in covers: those that wait on it, and those still running,
 * such as one in the step that asked for it. The link's user must have asked
 * in the link's Turn. True when a Turn continues and gives the answer.
 */
export async function resumeSignInTurn(
  app: Pick<AppContext, "stores">,
  ctx: HostEngineContext,
  link: CoreTurnLink,
  target: SignInTarget,
): Promise<boolean> {
  const { attempt, requests, targets, reason } = await readSignIn(
    ctx,
    link,
    target,
  );
  if (attempt === "expired") {
    return false;
  }
  // Recorded before the wait clears: a resumed Turn can end before a later
  // write, and a completion recorded after its end would show it as working.
  await mapBounded(targets, async (turnId) => {
    const request = requests
      .filter((request) => request.turnId === turnId)
      .at(-1)!;
    await recordAuthorizationCompleted(app, {
      conversationId: link.conversationId,
      kind: target.kind,
      provider: target.provider,
      actorId: target.userId,
      authorizationId: request.authorizationId,
      ...(request.expiresAtMs === undefined
        ? undefined
        : { expiresAtMs: request.expiresAtMs }),
    });
  });
  // The reason names this person, so the clear reaches every open Turn of
  // the Conversation: a waiter queues, and a step in flight that asks to
  // wait on it queues instead.
  await clearWait(ctx, { conversationId: link.conversationId, reason });
  return targets.length > 0;
}

// The person's requests for this sign-in, the Turns that it covers, and how
// it relates to the link's Turn.
async function readSignIn(
  ctx: HostEngineContext,
  { conversationId, turnId }: CoreTurnLink,
  { kind, provider, userId, authSessionId }: SignInTarget,
) {
  const events = await createSqlConversationEventStore(
    ctx.executor,
    ctx.state,
  ).loadEventsOfType(conversationId, "authorization_requested");
  const requests = events.flatMap(({ data }) =>
    data.type === "authorization_requested" &&
    data.kind === kind &&
    data.provider === provider &&
    data.actorId === userId &&
    data.turnId !== undefined
      ? [data]
      : [],
  );
  const reason = signInWaitReason(kind, provider, userId);
  const replaced =
    authSessionId !== undefined &&
    requests.at(-1)?.authSessionId !== authSessionId;
  if (replaced || !requests.some((request) => request.turnId === turnId)) {
    return { attempt: "expired" as const, requests, targets: [], reason };
  }
  const targets = await signInTurns(
    ctx,
    conversationId,
    reason,
    requests.map((request) => request.turnId!),
  );
  const attempt: SignInAttempt = targets.length > 0 ? "waiting" : "ended";
  return { attempt, requests, targets, reason };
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
