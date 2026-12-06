import { Hono } from "hono";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import { userPageOperations } from "./operations";

/** Where the API mounts these routes. */
export const USER_PAGES_API_PATH = "/api/user-pages";

/** Create the routes for plugin user pages. */
export function createUserPageRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of userPageOperations) {
    serveOperation(app, USER_PAGES_API_PATH, operation, services);
  }
  return app;
}
