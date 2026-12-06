import { Hono } from "hono";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import { workspaceOperations } from "./operations";

/** Where the API mounts these routes. */
export const WORKSPACES_API_PATH = "/api/workspaces";

/** Create the Workspace recipe routes. */
export function createWorkspaceRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of workspaceOperations) {
    serveOperation(app, WORKSPACES_API_PATH, operation, services);
  }
  return app;
}
