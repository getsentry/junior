import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
import {
  disconnectServiceAccount,
  getServiceAccountStatus,
  serviceAccountPlugins,
} from "@/chat/credentials/service-account";
import { logInfo } from "@/chat/logging";
import type { PluginDefinition } from "@/chat/plugins/types";
import { throwApiError } from "@/operations/http";
import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
} from "@/operations/operation";
import {
  disconnectServiceAccountResponseSchema,
  serviceAccountListSchema,
  serviceAccountParamsSchema,
} from "../schema/service-account";
import { assertAdmin } from "@/operations/viewer";

export function requirePlugin(
  app: Pick<AppContext, "catalog">,
  provider: string,
): PluginDefinition {
  const plugin = app.catalog.getDefinition(provider);
  if (!plugin?.manifest.accounts?.serviceAccount) {
    throwApiError(404, "Service account not found.");
  }
  return plugin;
}

export const listServiceAccountsOperation = defineOperation({
  name: "listServiceAccounts",
  description:
    "List the service account of each plugin and whether it is connected.",
  input: z.object({}),
  output: serviceAccountListSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    return {
      serviceAccounts: await mapBounded(
        serviceAccountPlugins(app.catalog.getProviders()),
        (plugin) => getServiceAccountStatus(app, plugin),
      ),
    };
  },
  api: { method: "GET", path: "/api/service-accounts" },
});

export const disconnectServiceAccountOperation = defineOperation({
  name: "disconnectServiceAccount",
  description: "Disconnect the service account of one plugin.",
  input: serviceAccountParamsSchema,
  output: disconnectServiceAccountResponseSchema,
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    readOnlyHint: false,
  },
  run: async (viewer, { provider }, { app }) => {
    assertAdmin(viewer);
    await disconnectServiceAccount(app, requirePlugin(app, provider));
    logInfo("dashboard.service_account.disconnected", {
      "app.credential.provider": provider,
    });
    return { disconnected: true as const };
  },
  api: { method: "DELETE", path: "/api/service-accounts/:provider" },
});

export const serviceAccountOperations: readonly SignedInOperation[] = [
  listServiceAccountsOperation,
  disconnectServiceAccountOperation,
];
