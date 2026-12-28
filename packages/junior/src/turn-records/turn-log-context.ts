import type { Source } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { actorLogContext } from "@/chat/credentials/context";
import { withLogContext, type LogContext } from "@/chat/logging";
import * as Sentry from "@/chat/sentry";
import type { EngineContext } from "@/core/engine-context";
import { juniorThreads, juniorTurnInbox } from "@/db/schema";
import { isTopLevel } from "@/threads/kind-behavior";
import { inputSource } from "@/turn-records/input-source";
import type { TurnRequester } from "@/turn-records/requester";

export function inThreadLogContext<
  M extends { threadId: string },
  A extends unknown[],
>(
  handler: (message: M, ...args: A) => Promise<void>,
): (message: M, ...args: A) => Promise<void> {
  return (message, ...args) =>
    withLogContext({ threadId: message.threadId }, () => {
      Sentry.getCurrentScope().setConversationId(message.threadId);
      return handler(message, ...args);
    });
}

export function requesterLogContext(
  found: TurnRequester | undefined,
): LogContext {
  const source = found?.requester.source;
  const kind = source?.kind;
  return {
    platform:
      kind === "slack" || kind === "web" || kind === "local" ? kind : undefined,
    ...slackThreadLogContext(source),
    ...(found
      ? actorLogContext(found.requester.payload.actor, found.credentialContext)
      : undefined),
  };
}

function slackThreadLogContext(source: Source | undefined): LogContext {
  if (source?.kind !== "slack") {
    return {};
  }
  const threadTs = source.threadTs ?? source.messageTs;
  return {
    destinationName: source.channelId,
    ...(threadTs
      ? { messageThreadId: `slack:${source.channelId}:${threadTs}` }
      : undefined),
  };
}

export async function findRootThreadId(
  executor: EngineContext["executor"],
  threadId: string,
): Promise<string | undefined> {
  const [row] = await executor
    .db()
    .select({
      rootThreadId: juniorThreads.rootThreadId,
      parentThreadId: juniorThreads.parentThreadId,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
  return (
    row?.rootThreadId ??
    (!row || isTopLevel({ parentThreadId: row.parentThreadId ?? undefined })
      ? threadId
      : undefined)
  );
}

export async function findTurnEventTypes(
  executor: EngineContext["executor"],
  turnId: string,
): Promise<string[]> {
  const rows = await executor
    .db()
    .select({ source: juniorTurnInbox.source })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turnId));
  return rows.flatMap((row) => {
    const source = inputSource(row.source);
    return source.kind === "event" ? [source.eventType] : [];
  });
}
