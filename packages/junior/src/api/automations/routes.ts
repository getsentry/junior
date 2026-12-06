import { Hono } from "hono";
import { serveOperation, type OperationServices } from "@/api/operation";
import type { JuniorApiEnv } from "@/api/route";
import { automationOperations } from "./operations";

/** Where the API mounts these routes. */
export const AUTOMATIONS_API_PATH = "/api/automations";

/** Create the Automation routes. */
export function createAutomationRoutes(
  options: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of automationOperations) {
    serveOperation(app, AUTOMATIONS_API_PATH, operation, options);
  }
  return app;
}
