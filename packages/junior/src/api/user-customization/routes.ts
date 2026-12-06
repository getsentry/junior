import { Hono } from "hono";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import { userCustomizationOperations } from "./operations";

/** Where the API mounts these routes. */
export const USER_CUSTOMIZATION_API_PATH = "/api/user-customization";

/** Create the routes for the viewer's customization. */
export function createUserCustomizationRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of userCustomizationOperations) {
    serveOperation(app, USER_CUSTOMIZATION_API_PATH, operation, services);
  }
  return app;
}
