import { and, eq } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import { turnEventKeyPrefix } from "@/core/turn/replies";
import { juniorThreadEvents } from "@/db/schema";
import type { ThreadsContext } from "@/threads/context";
import type { ThreadEvent } from "@/threads/history";

export async function loadReplyAgentMessage(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  threadId: string,
  messageId: string,
): Promise<ThreadEvent | undefined> {
  const reply = await app.stores.events.loadByIdempotencyKey(
    threadId,
    `message:${messageId}`,
  );
  return reply?.data.type === "message" &&
    reply.turnId &&
    reply.data.sourceSeq !== undefined
    ? await loadTurnAgentMessage(
        app,
        threadId,
        reply.turnId,
        reply.data.sourceSeq,
      )
    : await legacyLoadReplyAgentMessage(app, threadId, messageId);
}

async function legacyLoadReplyAgentMessage(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  threadId: string,
  messageId: string,
): Promise<ThreadEvent | undefined> {
  const match = /^(.+):assistant:(\d{1,9})$/.exec(messageId);
  if (!match) return undefined;
  const [, turnId, seq] = match;
  return await loadTurnAgentMessage(app, threadId, turnId!, Number(seq));
}

async function loadTurnAgentMessage(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  threadId: string,
  turnId: string,
  seq: number,
): Promise<ThreadEvent | undefined> {
  const [row] = await app.sql
    .db()
    .select({ idempotencyKey: juniorThreadEvents.idempotencyKey })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.seq, seq),
        eq(juniorThreadEvents.type, "assistant_message"),
      ),
    );
  const key = row?.idempotencyKey;
  return key?.startsWith(turnEventKeyPrefix(turnId))
    ? await app.stores.events.loadByIdempotencyKey(threadId, key)
    : undefined;
}
