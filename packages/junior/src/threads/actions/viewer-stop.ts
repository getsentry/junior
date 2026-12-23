import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { AttachmentsContext } from "@/chat/attachments/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import type { User } from "@sentry/junior-plugin-api";
import { stopThread } from "@/threads/actions/stop";
import { webActorUserIds } from "@/chat/credentials/legacy-web-actor-id";
import { returnedStopMessages } from "@/threads/actions/returned-stop-messages";
import { throwApiError } from "@/operations/http";
import type { StopThreadTurnResponse } from "@/threads/schema/stop";
import { readThreadAccessFromSql } from "@/threads/access";

export async function stopThreadTurnForViewer(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    ThreadsContext &
    Pick<PluginsContext, "catalog" | "plugins"> &
    Pick<AttachmentsContext, "attachmentStorage"> &
    GatewayProvidersContext &
    CoreHooksContext,
  viewer: User,
  threadId: string,
): Promise<StopThreadTurnResponse> {
  const threadStore = app.stores.threads;
  const thread = await threadStore.get({ threadId });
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

  const returnedToUserIds = webActorUserIds(viewer);
  try {
    const result = await stopThread(app, {
      threadId,
      threadStore,
      returnedToUserIds,
    });
    if (result.status !== "requested") {
      return {
        threadId,
        status: "no_work",
        stoppedInboundMessageIds: [],
        stoppedMessages: [],
      };
    }
    return {
      threadId,
      status: "requested",
      stoppedInboundMessageIds: result.droppedInputs.map(
        (input) => input.idempotencyKey,
      ),
      stoppedMessages: returnedStopMessages(
        result.droppedInputs,
        returnedToUserIds,
      ),
    };
  } catch (error) {
    throwApiError(500, "Unable to stop the active turn.", error);
  }
}
