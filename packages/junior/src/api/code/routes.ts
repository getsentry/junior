import { Hono } from "hono";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import { codeOperations } from "./operations";

/** Where the API mounts these routes. */
export const CODE_API_PATH = "/api/code";

/** Create the routes for the code analytics API. */
export function createCodeRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of codeOperations) {
    serveOperation(app, CODE_API_PATH, operation, services);
  }
  return app;
}
