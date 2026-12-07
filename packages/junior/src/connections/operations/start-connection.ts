import { isConnectableProvider, startConnection } from "../accounts";
import { webActorFromUser } from "@/conversations/web-input";
import { throwApiError } from "@/api/http";
import { defineOperation } from "@/api/operation";
import {
  connectionParamsSchema,
  startConnectionResponseSchema,
} from "../schema/connection";

/** Start connecting a plugin account, and return its authorization URL. */
export const startConnectionOperation = defineOperation({
  name: "startConnection",
  description: "Start connecting one plugin account.",
  input: connectionParamsSchema,
  output: startConnectionResponseSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    readOnlyHint: false,
  },
  run: async (viewer, { provider }, { app }) => {
    if (!isConnectableProvider(app, provider)) {
      throwApiError(404, "Connection not found.");
    }
    const result = await startConnection(
      app,
      provider,
      webActorFromUser(viewer),
    );
    if (!result.ok) throwApiError(503, result.error);
    return { authorizationUrl: result.authorizationUrl };
  },
  api: { method: "POST", path: "/api/connections/:provider" },
});
