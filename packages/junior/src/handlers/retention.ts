import type { AppContext } from "@/app/context-types";
import { runRetentionPurge } from "@/chat/conversations/retention";
import {
  createAttachmentStorage,
  type AttachmentStorage,
} from "@/chat/attachments/storage";
import { logException } from "@/chat/logging";
import { reportTableSizes } from "@/db/table-size";
import { verifySchedulerRequest } from "@/handlers/scheduler-auth";

/**
 * Handle the authenticated internal retention cron. One request runs a single
 * bounded purge batch and returns its counts. Failures are contained here so
 * retention can never affect task execution, heartbeat recovery, or delivery.
 */
export async function GET(
  request: Request,
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  options: { attachmentStorage?: AttachmentStorage } = {},
): Promise<Response> {
  if (!verifySchedulerRequest(app, request)) {
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const result = await runRetentionPurge(app, {
      attachmentStorage:
        options.attachmentStorage ??
        createAttachmentStorage(app.config.attachmentStorage),
      nowMs: Date.now(),
    });
    // Best-effort telemetry: a failure must not fail the purge response.
    await reportTableSizes(app.sql).catch((error: unknown) => {
      logException(error, "db.table_size.failed");
    });
    return Response.json(result, { status: 200 });
  } catch (error) {
    logException(error, "retention.run.failed");
    return new Response("Retention purge failed", { status: 500 });
  }
}
