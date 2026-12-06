import { Hono } from "hono";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import { cacheWarmingOperations } from "./operations";

/** Where the API mounts these routes. */
export const CACHE_WARMING_API_PATH = "/api/cache-warming";

/**
 * Create the cache warming routes: its savings and cache health for the
 * System page, and admin-only routes that show and close the breakers.
 */
export function createCacheWarmingRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of cacheWarmingOperations) {
    serveOperation(app, CACHE_WARMING_API_PATH, operation, services);
  }
  return app;
}
