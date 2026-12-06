import { Hono } from "hono";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import { spaceOperations } from "./operations";

/** Where the API mounts these routes. */
export const SPACES_API_PATH = "/api/spaces";

/** Create the routes that list, create, read, change, and archive Spaces. */
export function createSpaceRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of spaceOperations) {
    serveOperation(app, SPACES_API_PATH, operation, services);
  }
  return app;
}
