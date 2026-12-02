import { runAutoArchiveSweep } from "@/api/conversations/auto-archive";
import type { AppContext } from "@/app/context-types";
import { logException } from "@/chat/logging";
import { verifySchedulerRequest } from "@/handlers/scheduler-auth";

/**
 * Handle the authenticated auto-archive cron. One request runs one bounded
 * sweep. Failures stay here so archive state never affects task execution.
 */
export async function GET(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  request: Request,
): Promise<Response> {
  if (!verifySchedulerRequest(app, request)) {
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const result = await runAutoArchiveSweep(app, { nowMs: Date.now() });
    return Response.json(result, { status: 200 });
  } catch (error) {
    logException(error, "auto_archive.run.failed");
    return new Response("Auto-archive failed", { status: 500 });
  }
}
