/** Own the cache warming operations. */
import * as z from "zod";
import { closeBreaker, connectedState } from "@/chat/cache-warming/request";
import { logInfo } from "@/chat/logging";
import { throwApiError } from "../http";
import { defineOperation, type SignedInOperation } from "../operation";
import {
  cacheHealthQuerySchema,
  cacheHealthReportSchema,
  cacheWarmingBreakerListSchema,
  cacheWarmingBreakerParamsSchema,
  cacheWarmingSavingsQuerySchema,
  cacheWarmingSavingsReportSchema,
  closeCacheWarmingBreakerResponseSchema,
} from "../schema/cache-warming";
import { assertAdmin } from "../viewer";
import { readCacheHealth, warmedBreakerStates } from "./health";
import { readCacheWarmingSavings } from "./savings";

const readAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: true,
} as const;

/** Read what cache warming saved, for the System page. */
export const getCacheWarmingSavingsOperation = defineOperation({
  name: "getCacheWarmingSavings",
  description: "Read what prompt cache warming saved in the last days.",
  input: cacheWarmingSavingsQuerySchema,
  output: cacheWarmingSavingsReportSchema,
  annotations: readAnnotations,
  run: async (_viewer, { days }, { app }) =>
    await readCacheWarmingSavings(app, days),
  api: { method: "GET", path: "/api/cache-warming/savings" },
});

/** Read the prompt cache health of agent model calls, for the System page. */
export const getCacheHealthOperation = defineOperation({
  name: "getCacheHealth",
  description: "Read the prompt cache health of agent model calls.",
  input: cacheHealthQuerySchema,
  output: cacheHealthReportSchema,
  annotations: readAnnotations,
  run: async (_viewer, { window }, { app }) =>
    await readCacheHealth(app, window, app.config.bot),
  api: { method: "GET", path: "/api/cache-warming/health" },
});

/** List the cache warming breakers. Only a Junior admin can read them. */
export const listCacheWarmingBreakersOperation = defineOperation({
  name: "listCacheWarmingBreakers",
  description: "List the cache warming breakers of each provider.",
  input: z.object({}),
  output: cacheWarmingBreakerListSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    return { breakers: await warmedBreakerStates(app, app.config.bot) };
  },
  api: { method: "GET", path: "/api/cache-warming/breakers" },
});

/**
 * Close a cache warming breaker before it closes by itself. A breaker stops
 * warming for every Conversation, so only a Junior admin can close one.
 */
export const closeCacheWarmingBreakerOperation = defineOperation({
  name: "closeCacheWarmingBreaker",
  description: "Close the cache warming breaker of one provider.",
  input: cacheWarmingBreakerParamsSchema,
  output: closeCacheWarmingBreakerResponseSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    readOnlyHint: false,
  },
  run: async (viewer, { provider }, { app }) => {
    assertAdmin(viewer);
    if (!(await closeBreaker(await connectedState(app), provider))) {
      throwApiError(404, "Breaker not found.");
    }
    logInfo("dashboard.cache_warming.breaker_closed", {
      "app.cache_warming.provider": provider,
    });
    return { closed: true as const };
  },
  api: { method: "DELETE", path: "/api/cache-warming/breakers/:provider" },
});

/** Every cache warming operation. */
export const cacheWarmingOperations: readonly SignedInOperation[] = [
  getCacheWarmingSavingsOperation,
  getCacheHealthOperation,
  listCacheWarmingBreakersOperation,
  closeCacheWarmingBreakerOperation,
];
