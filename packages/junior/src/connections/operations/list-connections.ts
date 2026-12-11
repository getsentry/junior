import * as z from "zod";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { listConnections } from "../accounts";
import { defineOperation, readAnnotations } from "@/api/operation";
import { connectionListSchema } from "../schema/connection";

/** List the plugin accounts that the viewer can connect, and their state. */
export const listConnectionsOperation = defineOperation({
  name: "listConnections",
  description: "List the plugin accounts that you can connect.",
  input: z.object({}),
  output: connectionListSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => ({
    connections: await listConnections(
      app,
      viewer.id,
      createUserTokenStore(app),
    ),
  }),
  api: { method: "GET", path: "/api/connections" },
});
