import { createUserTokenStore } from "@/chat/capabilities/factory";
import { disconnectConnection, isConnectableProvider } from "../accounts";
import { logInfo } from "@/chat/logging";
import { throwApiError } from "@/api/http";
import { defineOperation } from "@/api/operation";
import {
  connectionParamsSchema,
  disconnectConnectionResponseSchema,
} from "../schema/connection";

/** Disconnect one of the viewer's plugin accounts. */
export const disconnectConnectionOperation = defineOperation({
  name: "disconnectConnection",
  description: "Disconnect one of your plugin accounts.",
  input: connectionParamsSchema,
  output: disconnectConnectionResponseSchema,
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    readOnlyHint: false,
  },
  run: async (viewer, { provider }, { app }) => {
    if (!isConnectableProvider(app, provider)) {
      throwApiError(404, "Connection not found.");
    }
    await disconnectConnection(
      app,
      viewer.id,
      provider,
      createUserTokenStore(app),
    );
    logInfo("dashboard.credential.unlinked", {
      "app.credential.provider": provider,
    });
    return { disconnected: true as const };
  },
  api: { method: "DELETE", path: "/api/connections/:provider" },
});
