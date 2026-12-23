import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { User } from "@sentry/junior-plugin-api";
import { webActorUserIds } from "@/chat/credentials/legacy-web-actor-id";
import { throwApiError } from "@/operations/http";
import type {
  SteerThreadPendingMessagesBody,
  SteerThreadPendingMessagesResponse,
} from "@/threads/schema/pending-messages";
import { readThreadAccessFromSql } from "@/threads/access";
import { and, inArray, sql } from "drizzle-orm";
import { steerWaitingInputsWhere } from "@/core/turn/schedule";
import { juniorTurnInbox } from "@/db/schema";
import { createEngineContext } from "@/turn-steps/engine-context";

export async function steerThreadPendingMessagesForViewer(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  viewer: User,
  threadId: string,
  body: SteerThreadPendingMessagesBody,
): Promise<SteerThreadPendingMessagesResponse> {
  const thread = await app.stores.threads.get({
    threadId,
  });
  if (!thread) {
    throwApiError(404, "Thread not found.");
  }

  const access = await readThreadAccessFromSql(
    app.sql.db(),
    [threadId],
    viewer,
  );
  if (!access.get(threadId)?.isParticipant) {
    throwApiError(
      403,
      "Only conversation participants can steer queued messages.",
    );
  }

  const authorIds = webActorUserIds(viewer);
  if (body.inboundMessageIds.length === 0) {
    return { threadId, steeredInboundMessageIds: [] };
  }
  const steeredInboundMessageIds = await steerWaitingInputsWhere(
    createEngineContext(app),
    threadId,
    and(
      sql`${juniorTurnInbox.source} ->> 'kind' = 'web'`,
      inArray(juniorTurnInbox.idempotencyKey, [...body.inboundMessageIds]),
      inArray(sql<string>`${juniorTurnInbox.payload} -> 'actor' ->> 'userId'`, [
        ...authorIds,
      ]),
    )!,
  );
  return { threadId, steeredInboundMessageIds };
}
