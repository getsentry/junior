import { Hono } from "hono";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import { gatewayProviderOperations } from "./operations";

/** Where the API mounts these routes. */
export const GATEWAY_PROVIDERS_API_PATH = "/api/gateway-providers";

/** Create the admin-only routes of the "Enabled providers" setting. */
export function createGatewayProviderRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of gatewayProviderOperations) {
    serveOperation(app, GATEWAY_PROVIDERS_API_PATH, operation, services);
  }
  return app;
}
