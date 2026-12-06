/** Own the operations of the "Enabled providers" setting. */
import type { StateAdapter } from "chat";
import * as z from "zod";
import type { WarmedModels } from "@/api/cache-warming/health";
import { mapBounded } from "@/chat/fan-out";
import {
  readEnabledProviders,
  readServedProviders,
  saveEnabledProviders,
} from "@/chat/gateway-providers/routing";
import { logInfo } from "@/chat/logging";
import { defineOperation, type SignedInOperation } from "../operation";
import {
  gatewayProvidersSchema,
  updateGatewayProvidersBodySchema,
  type GatewayProviders,
} from "../schema/gateway-providers";
import { assertAdmin } from "../viewer";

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

// The setting changes where every agent model call goes, and a narrow list
// makes calls fail when its providers are down, so only a Junior admin can
// read or change it.

/** Read the "Enabled providers" setting and the providers it can name. */
export const getGatewayProvidersOperation = defineOperation({
  name: "getGatewayProviders",
  description:
    "Read the AI Gateway providers that agent model calls may use, and the providers that serve each agent model.",
  input: z.object({}),
  output: gatewayProvidersSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    readOnlyHint: true,
  },
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    return await readGatewayProviders(app.state, app.config.bot);
  },
  api: { method: "GET", path: "/api/gateway-providers" },
});

/** Change the "Enabled providers" setting. `null` enables every provider. */
export const updateGatewayProvidersOperation = defineOperation({
  name: "updateGatewayProviders",
  description:
    "Choose the AI Gateway providers that agent model calls may use. Null enables every provider.",
  input: updateGatewayProvidersBodySchema,
  output: gatewayProvidersSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    readOnlyHint: false,
  },
  run: async (viewer, { enabled }, { app }) => {
    assertAdmin(viewer);
    // Read before the write, so a failed provider lookup fails the save
    // instead of reporting an error for a setting that changed.
    const current = await readGatewayProviders(app.state, app.config.bot);
    await saveEnabledProviders(app, enabled);
    logInfo("dashboard.gateway_providers.updated", {
      "app.gateway.enabled_providers": enabled ?? ["*"],
    });
    return { ...current, enabled };
  },
  api: { method: "PUT", path: "/api/gateway-providers" },
});

/** Every operation of the "Enabled providers" setting. */
export const gatewayProviderOperations: readonly SignedInOperation[] = [
  getGatewayProvidersOperation,
  updateGatewayProvidersOperation,
];
