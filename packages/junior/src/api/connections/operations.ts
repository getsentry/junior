/**
 * Own the operations on the viewer's plugin accounts. Connections belong to
 * the viewer's User id, which is the web Actor id and the credential subject
 * for the viewer's Conversations.
 */
import * as z from "zod";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import {
  disconnectConnection,
  isConnectableProvider,
  listConnections,
  startConnection,
} from "@/chat/credentials/connections";
import { webActorFromUser } from "@/chat/conversations/web-input";
import { logInfo } from "@/chat/logging";
import { throwApiError } from "../http";
import { defineOperation, type SignedInOperation } from "../operation";
import {
  connectionListSchema,
  connectionParamsSchema,
  disconnectConnectionResponseSchema,
  startConnectionResponseSchema,
} from "../schema/connection";

/** List the plugin accounts that the viewer can connect, and their state. */
export const listConnectionsOperation = defineOperation({
  name: "listConnections",
  description: "List the plugin accounts that you can connect.",
  input: z.object({}),
  output: connectionListSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    readOnlyHint: true,
  },
  run: async (viewer, _input, { app }) => ({
    connections: await listConnections(
      app,
      viewer.id,
      createUserTokenStore(app),
    ),
  }),
  api: { method: "GET", path: "/api/connections" },
});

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

/** Every connection operation. */
export const connectionOperations: readonly SignedInOperation[] = [
  listConnectionsOperation,
  startConnectionOperation,
  disconnectConnectionOperation,
];
