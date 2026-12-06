import { Hono } from "hono";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import { personalTokenOperations } from "./operations";

/** Where the API mounts these routes. */
export const PERSONAL_TOKENS_API_PATH = "/api/personal-tokens";

/** Create the routes for the viewer's personal API tokens. */
export function createPersonalTokenRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of personalTokenOperations) {
    serveOperation(app, PERSONAL_TOKENS_API_PATH, operation, services);
  }
  return app;
}
