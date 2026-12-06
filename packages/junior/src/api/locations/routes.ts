import { Hono } from "hono";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import { locationOperations } from "./operations";

/** Where the API mounts these routes. */
export const LOCATIONS_API_PATH = "/api/locations";

/** Create the routes for the location directory. */
export function createLocationRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of locationOperations) {
    serveOperation(app, LOCATIONS_API_PATH, operation, services);
  }
  return app;
}
