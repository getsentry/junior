/** Own the cache warming operations. */
import * as z from "zod";
import { closeBreaker, connectedState } from "@/chat/cache-warming/request";
import { logInfo } from "@/chat/logging";
import { throwApiError } from "../http";
import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
} from "../operation";
import {
  cacheHealthQuerySchema,
  cacheHealthReportSchema,
  cacheWarmingBreakerListSchema,
  cacheWarmingBreakerParamsSchema,
  cacheWarmingSavingsQuerySchema,
  cacheWarmingSavingsReportSchema,
  closeCacheWarmingBreakerResponseSchema,
} from "../schema/cache-warming";
import { agentSystemRead } from "../system/agent-tool";
import { assertAdmin } from "../viewer";
import {
  agentCacheHealth,
  agentCacheHealthSchema,
  agentSavingsReport,
  agentSavingsReportSchema,
} from "./agent-output";
import { readCacheHealth, warmedBreakerStates } from "./health";
import { readCacheWarmingSavings } from "./savings";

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
  agent: {
    ...agentSystemRead,
    description:
      "Read what prompt cache warming saved on each recent UTC day, today included, and in total, in US dollars. Net savings are the cache writes that warming avoided less the cost of the warmup calls.",
    input: {
      schema: z
        .object({
          days: z
            .union([z.literal(1), z.literal(7), z.literal(30), z.literal(90)])
            .optional()
            .describe("Trailing UTC days to read. Default 30."),
        })
        .strict(),
      toInput: ({ days }) => ({
        days: days === undefined ? undefined : (`${days}` as const),
      }),
    },
    output: {
      schema: agentSavingsReportSchema,
      toOutput: agentSavingsReport,
    },
  },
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
  agent: {
    ...agentSystemRead,
    description:
      "Read the prompt cache health of agent model calls in a recent window, from this deployment's own Sentry telemetry: calls, input and cache write tokens, full cache rewrites, warmups, idle period outcomes, and warming breakers.",
    input: {
      schema: z
        .object({
          window: z
            .enum(["24h", "7d"])
            .optional()
            .describe(
              "Window to read, in hour buckets for 24h and 6 hour buckets for 7d. Default 24h.",
            ),
        })
        .strict(),
      toInput: (input) => input,
    },
    output: {
      schema: agentCacheHealthSchema,
      toOutput: agentCacheHealth,
    },
  },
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
