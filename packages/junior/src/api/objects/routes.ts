import { Hono } from "hono";
import type { AppContext } from "@/app/context-types";
import { jsonResponse } from "@/operations/http";
import type { JuniorApiEnv } from "@/operations/route-env";
import {
  objectLinksQuerySchema,
  objectLinksReportSchema,
} from "../schema/object-link";
import { validateRequest } from "@/operations/validation";
import { requireViewer } from "@/operations/viewer";
import {
  OBJECT_LINK_TTL_MS,
  resolveObjectLinks,
} from "@/chat/object-cards/resolve";

export function createObjectRoutes(options: {
  app: AppContext;
}): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  app.get(
    "/",
    requireViewer,
    validateRequest("query", objectLinksQuerySchema, "Invalid object links."),
    async (context) =>
      jsonResponse(
        objectLinksReportSchema,
        {
          objects: await resolveObjectLinks(
            options.app,
            context.get("viewer"),
            context.req.valid("query").url,
          ),
        },
        {
          headers: {
            "cache-control": `private, max-age=${OBJECT_LINK_TTL_MS / 1000}`,
            vary: "Authorization, Cookie",
          },
        },
      ),
  );
  return app;
}
