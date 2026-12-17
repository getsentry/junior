import type { AppContext } from "@/app/context-types";
import { logException } from "@/chat/logging";
import { JUNIOR_THREAD_STATE_TTL_MS } from "@/chat/state/ttl";
import { findOpenTurns } from "@/core/turn/state";
import { withThreadEventLock } from "@/thread-events/lock";

function deferredMoveKey(threadId: string): string {
  return `junior:slack:deferred-move:${threadId}`;
}

function legacyDeferredMoveKey(threadId: string): string {
  return `junior:conversation:v2:deferred-move:${threadId}`;
}

export async function coreTurnOpen(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<boolean> {
  const open = await findOpenTurns({ executor: app.sql }, threadId);
  return open.length > 0;
}

async function readDeferredMove(
  app: Pick<AppContext, "state">,
  threadId: string,
): Promise<unknown> {
  const stored = await app.state.get(deferredMoveKey(threadId));
  if (stored !== null) return stored;
  return (await app.state.get(legacyDeferredMoveKey(threadId))) ?? undefined;
}

export async function deferThreadMove(
  app: Pick<AppContext, "sql" | "state">,
  args: { threadId: string; move: unknown },
): Promise<{ status: "idle" } | { move: unknown; status: "deferred" }> {
  return await withThreadEventLock(app.sql, args.threadId, async () => {
    if (!(await coreTurnOpen(app, args.threadId))) return { status: "idle" };
    const stored = await readDeferredMove(app, args.threadId);
    if (stored !== undefined) return { move: stored, status: "deferred" };
    await app.state.set(
      deferredMoveKey(args.threadId),
      args.move,
      JUNIOR_THREAD_STATE_TTL_MS,
    );
    return { move: args.move, status: "deferred" };
  });
}

async function takeDeferredMove(
  app: Pick<AppContext, "sql" | "state">,
  threadId: string,
): Promise<unknown> {
  if ((await readDeferredMove(app, threadId)) === undefined) return undefined;
  return await withThreadEventLock(app.sql, threadId, async () => {
    if (await coreTurnOpen(app, threadId)) return undefined;
    const stored = await readDeferredMove(app, threadId);
    if (stored === undefined) return undefined;
    await app.state.delete(deferredMoveKey(threadId));
    await app.state.delete(legacyDeferredMoveKey(threadId));
    return stored;
  });
}

export async function runDeferredThreadMove(
  app: Pick<AppContext, "config" | "slackAdapter" | "sql" | "state" | "stores">,
  threadId: string,
): Promise<void> {
  const move = await takeDeferredMove(app, threadId);
  if (move === undefined) return;
  try {
    const { continueDeferredSlackClick } =
      await import("@/chat/ingress/slack-thread-unfurl");
    await continueDeferredSlackClick(app, move, app.slackAdapter);
  } catch (error) {
    logException(error, "slack.continue_here.deferred.failed", {
      "gen_ai.conversation.id": threadId,
    });
  }
}
