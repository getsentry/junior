import type { AppContext } from "@/app/context-types";
import { runRetentionPurge } from "@/threads/retention";
import { logException } from "@/chat/logging";
import { reportTableSizes } from "@/db/table-size";
import { verifySchedulerRequest } from "@/handlers/scheduler-auth";

export async function GET(
  request: Request,
  app: Pick<
    AppContext,
    | "coreRegistrations"
    | "attachmentStorage"
    | "config"
    | "plugins"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
): Promise<Response> {
  if (!verifySchedulerRequest(app, request)) {
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const result = await runRetentionPurge(app, {
      attachmentStorage: app.attachmentStorage,
      nowMs: Date.now(),
    });
    await reportTableSizes(app.sql).catch((error: unknown) => {
      logException(error, "db.table_size.failed");
    });
    return Response.json(result, { status: 200 });
  } catch (error) {
    logException(error, "retention.run.failed");
    return new Response("Retention purge failed", { status: 500 });
  }
}
