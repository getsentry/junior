import type { StateAdapter } from "chat";
import type { AppContext } from "@/app/context-types";
import { Hono } from "hono";
import type { WarmedModels } from "@/api/cache-warming/health";
import { mapBounded } from "@/chat/fan-out";
import {
  readEnabledProviders,
  readServedProviders,
  saveEnabledProviders,
} from "@/chat/gateway-providers/routing";
import { logInfo } from "@/chat/logging";
import { jsonResponse } from "../http";
import type { JuniorApiEnv } from "../route";
import {
  gatewayProvidersSchema,
  updateGatewayProvidersBodySchema,
  type GatewayProviders,
} from "../schema/gateway-providers";
import { validateRequest } from "../validation";
import { requireAdmin } from "../viewer";

async function readGatewayProviders(
  state: StateAdapter,
  warmed: WarmedModels,
): Promise<GatewayProviders> {
  // The agent model and its refusal fallback hold the largest prompt caches.
  const modelIds = [
    ...new Set([
      warmed.modelId,
      ...(warmed.refusalFallbackModelId ? [warmed.refusalFallbackModelId] : []),
    ]),
  ];
  const [enabled, models] = await Promise.all([
    readEnabledProviders(state),
    mapBounded(modelIds, async (id) => ({
      id,
      providers: await readServedProviders(state, id),
    })),
  ]);
  const providers = new Set(models.flatMap((model) => model.providers));
  return {
    enabled,
    providers: [...providers].sort(),
    models,
  };
}

/**
 * Create the admin-only routes of the "Enabled providers" setting.
 *
 * The setting changes where every agent model call goes, and a narrow list
 * makes calls fail when its providers are down, so only a Junior admin can
 * read or change it.
 */
export function createGatewayProviderRoutes(options: {
  app: AppContext;
  warmed: WarmedModels;
}): Hono<JuniorApiEnv> {
  const { warmed } = options;
  const app = new Hono<JuniorApiEnv>();

  app.get("/", requireAdmin, async () =>
    jsonResponse(
      gatewayProvidersSchema,
      await readGatewayProviders(options.app.state, warmed),
    ),
  );

  app.put(
    "/",
    requireAdmin,
    validateRequest(
      "json",
      updateGatewayProvidersBodySchema,
      "Invalid request body.",
    ),
    async (context) => {
      const { enabled } = context.req.valid("json");
      // Read before the write, so a failed provider lookup fails the save
      // instead of reporting an error for a setting that changed.
      const current = await readGatewayProviders(options.app.state, warmed);
      await saveEnabledProviders(options.app.state, enabled);
      logInfo("dashboard.gateway_providers.updated", {
        "app.gateway.enabled_providers": enabled ?? ["*"],
      });
      return jsonResponse(gatewayProvidersSchema, { ...current, enabled });
    },
  );

  return app;
}
