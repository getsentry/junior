import { Hono } from "hono";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import { inboxSnoozeOperations } from "./operations";

/** Where the API mounts these routes. */
export const INBOX_SNOOZES_API_PATH = "/api/inbox/snoozes";

/**
 * Create the routes of the viewer's Inbox snoozes. The snoozed rows are
 * listed by `GET /api/inbox-items?for=viewer&snoozed=true`.
 */
export function createInboxSnoozeRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of inboxSnoozeOperations) {
    serveOperation(app, INBOX_SNOOZES_API_PATH, operation, services);
  }
  return app;
}
