import { Hono } from "hono";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import { searchOperations } from "./operations";

/** Where the API mounts these routes. */
export const SEARCH_API_PATH = "/api/search";

/** Create the routes for the command palette search. */
export function createSearchRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of searchOperations) {
    serveOperation(app, SEARCH_API_PATH, operation, services);
  }
  return app;
}
