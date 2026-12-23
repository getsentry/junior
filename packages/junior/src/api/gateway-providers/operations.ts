import type { StateAdapter } from "chat";
import * as z from "zod";
import type { WarmedModels } from "@/api/cache-warming/health";
import { mapBounded } from "@/fan-out";
import {
  readEnabledProviders,
  readServedProviders,
  saveEnabledProviders,
} from "@/chat/gateway-providers/routing";
import { logInfo } from "@/chat/logging";
import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
  writeAnnotations,
} from "@/operations/operation";
import {
  gatewayProvidersSchema,
  updateGatewayProvidersBodySchema,
  type GatewayProviders,
} from "../schema/gateway-providers";
import { assertAdmin } from "@/operations/viewer";

async function readGatewayProviders(
  state: StateAdapter,
  warmed: WarmedModels,
): Promise<GatewayProviders> {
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

export const getGatewayProvidersOperation = defineOperation({
  name: "getGatewayProviders",
  description:
    "Read the AI Gateway providers that agent model calls may use, and the providers that serve each agent model.",
  input: z.object({}),
  output: gatewayProvidersSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    return await readGatewayProviders(app.state, app.config.bot);
  },
  api: { method: "GET", path: "/api/gateway-providers" },
});

export const updateGatewayProvidersOperation = defineOperation({
  name: "updateGatewayProviders",
  description:
    "Choose the AI Gateway providers that agent model calls may use. Null enables every provider.",
  input: updateGatewayProvidersBodySchema,
  output: gatewayProvidersSchema,
  annotations: writeAnnotations,
  run: async (viewer, { enabled }, { app }) => {
    assertAdmin(viewer);
    const current = await readGatewayProviders(app.state, app.config.bot);
    await saveEnabledProviders(app, enabled);
    logInfo("dashboard.gateway_providers.updated", {
      "app.gateway.enabled_providers": enabled ?? ["*"],
    });
    return { ...current, enabled };
  },
  api: { method: "PUT", path: "/api/gateway-providers" },
});

export const gatewayProviderOperations: readonly SignedInOperation[] = [
  getGatewayProvidersOperation,
  updateGatewayProvidersOperation,
];
