import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import { cancelPendingInputs } from "@/threads/actions/cancel-inputs";
import type { User } from "@sentry/junior-plugin-api";
import { throwApiError } from "@/operations/http";
import type {
  CancelThreadPendingMessagesBody,
  CancelThreadPendingMessagesResponse,
} from "@/threads/schema/pending-messages";
import { readThreadAccessFromSql } from "@/threads/access";

export async function cancelThreadPendingMessagesForViewer(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    CoreHooksContext,
  viewer: User,
  threadId: string,
  body: CancelThreadPendingMessagesBody = {},
): Promise<CancelThreadPendingMessagesResponse> {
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
    throwApiError(404, "Thread not found.");
  }

  try {
    const result = await cancelPendingInputs(app, {
      threadId,
      ...(body.inboundMessageIds
        ? { inboundMessageIds: body.inboundMessageIds }
        : undefined),
      ...(body.receivedBefore
        ? { receivedBeforeMs: Date.parse(body.receivedBefore) }
        : undefined),
    });
    return {
      cancelledCount: result.cancelledInboundMessageIds.length,
      cancelledInboundMessageIds: result.cancelledInboundMessageIds,
      threadId,
    };
  } catch (error) {
    throwApiError(500, "Unable to cancel queued messages.", error);
  }
}
