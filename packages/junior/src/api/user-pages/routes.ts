import type { AppContext } from "@/app/context-types";
import { Hono } from "hono";
import * as z from "zod";
import {
  pluginUserPageContentSchema,
  pluginUserPageCursorSchema,
  pluginUserPageFilterSchema,
  pluginUserPageLinksSchema,
  pluginUserPageQuerySchema,
} from "@sentry/junior-plugin-api";
import {
  readPluginUserPage,
  readPluginUserPageLinks,
} from "@/chat/plugins/user-pages";
import type { JuniorApiEnv } from "../route";
import { apiErrorSchema } from "../schema/response";
import { jsonResponse } from "../http";
import { validateRequest } from "../validation";
import { requireViewer } from "../viewer";

const userPageQuerySchema = z.object({
  cursor: z.preprocess(
    (value) => value || undefined,
    pluginUserPageCursorSchema,
  ),
  filter: z.preprocess(
    (value) => value || undefined,
    pluginUserPageFilterSchema,
  ),
  limit: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(1).max(50).default(20),
  ),
  q: z.preprocess((value) => value || undefined, pluginUserPageQuerySchema),
});

/** Create authenticated discovery and read routes for plugin user pages. */
export function createUserPageRoutes(options: {
  app: AppContext;
}): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();

  app.get("/", (context) =>
    jsonResponse(
      pluginUserPageLinksSchema,
      readPluginUserPageLinks(options.app, context.get("viewer")),
    ),
  );
  app.get(
    "/:pluginName/:pageId",
    requireViewer,
    validateRequest("query", userPageQuerySchema, "Invalid user page query."),
    async (context) => {
      const viewer = context.get("viewer");
      const { q, ...query } = context.req.valid("query");
      const page = await readPluginUserPage(options.app, {
        email: viewer.email,
        pageId: context.req.param("pageId"),
        pluginName: context.req.param("pluginName"),
        query: { ...query, ...(q === undefined ? undefined : { query: q }) },
      });
      return page
        ? jsonResponse(pluginUserPageContentSchema, page)
        : jsonResponse(
            apiErrorSchema,
            { error: "User page not found." },
            { status: 404 },
          );
    },
  );

  return app;
}
