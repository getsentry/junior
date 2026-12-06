import { Hono } from "hono";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import { connectionOperations } from "./operations";

/** Where the API mounts these routes. */
export const CONNECTIONS_API_PATH = "/api/connections";

/** Create the routes for the viewer's plugin accounts. */
export function createConnectionRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of connectionOperations) {
    serveOperation(app, CONNECTIONS_API_PATH, operation, services);
  }
  return app;
}
