import { Hono } from "hono";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import { notificationOperations } from "./operations";

/** Where the API mounts these routes. */
export const NOTIFICATIONS_API_PATH = "/api/notifications";

/**
 * Create the routes for the viewer's push notifications: browser
 * subscriptions, notification hours, and a test notification.
 */
export function createNotificationRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of notificationOperations) {
    serveOperation(app, NOTIFICATIONS_API_PATH, operation, services);
  }
  return app;
}
