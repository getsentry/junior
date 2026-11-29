import type { AppContext } from "@/app/context-types";
import { Hono } from "hono";
import { listSpaceConfiguration } from "@/chat/spaces/configuration";
import { jsonResponse } from "../http";
import type { JuniorApiEnv } from "../route";
import { spaceConfigurationSchema } from "../schema/space-configuration";
import { requireViewer } from "../viewer";
import { requireSpace, spaceParamsValidator } from "./access";

/**
 * Create the route that reads a Space's configuration. Anyone who reads the
 * Space reads it. Junior changes it with its `setConfiguration` tool,
 * when a member asks.
 */
export function createSpaceConfigurationRoutes(options: {
  app: AppContext;
}): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();

  app.get(
    "/:spaceId/configuration",
    requireViewer,
    spaceParamsValidator,
    async (context) => {
      const { spaceId } = context.req.valid("param");
      await requireSpace(options.app, context.get("viewer").id, spaceId);
      const entries = await listSpaceConfiguration(options.app, spaceId);
      return jsonResponse(spaceConfigurationSchema, {
        entries: entries.map((entry) => ({
          ...entry,
          updatedAt: entry.updatedAt.toISOString(),
        })),
      });
    },
  );

  return app;
}
