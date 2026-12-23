import type { AppContext } from "@/app/context-types";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { mapBounded } from "@/fan-out";
import type { AuthorizationKind } from "@/threads/history";
import { recordAuthorizationCompleted } from "@/threads/projection";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import type { CoreTurnLink } from "@/chat/oauth-flow";
import { deleteSignInTokens } from "@/chat/credentials/sign-in-tokens";
import { clearWait } from "@/core/turn/wait";
import { juniorTurns } from "@/db/schema";
import { signInWaitReason } from "./auth-gate";
import type { HostEngineContext } from "./engine-context";

export type SignInTarget = {
  kind: AuthorizationKind;
  provider: string;
  userId: string;
  authSessionId?: string;
};

export type SignInAttempt = "waiting" | "ended" | "expired";

export async function readSignInAttempt(
  ctx: HostEngineContext,
  link: CoreTurnLink,
  target: SignInTarget,
): Promise<SignInAttempt> {
  return (await readSignIn(ctx, link, target)).attempt;
}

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
  await mapBounded(targets, async (turnId) => {
    const request = requests
      .filter((request) => request.turnId === turnId)
      .at(-1)!;
    await recordAuthorizationCompleted(app, {
      threadId: link.threadId,
      kind: target.kind,
      provider: target.provider,
      actorId: target.userId,
      authorizationId: request.authorizationId,
      ...(request.expiresAtMs === undefined
        ? undefined
        : { expiresAtMs: request.expiresAtMs }),
    });
  });
  await clearWait(ctx, { threadId: link.threadId, reason });
  await mapBounded(targets, (turnId) =>
    deleteSignInTokens(ctx, {
      turnId,
      kind: target.kind,
      provider: target.provider,
      userId: target.userId,
    }),
  );
  return targets.length > 0;
}

async function readSignIn(
  ctx: HostEngineContext,
  { threadId, turnId }: CoreTurnLink,
  { kind, provider, userId, authSessionId }: SignInTarget,
) {
  const events = await createSqlThreadEventStore(
    ctx.executor,
    ctx.state,
  ).loadEventsOfType(threadId, "authorization_requested");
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
    threadId,
    reason,
    requests.map((request) => request.turnId!),
  );
  const attempt: SignInAttempt = targets.length > 0 ? "waiting" : "ended";
  return { attempt, requests, targets, reason };
}

async function signInTurns(
  ctx: HostEngineContext,
  threadId: string,
  reason: string,
  requestTurnIds: string[],
): Promise<string[]> {
  const turns = await ctx.executor
    .db()
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.threadId, threadId),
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
