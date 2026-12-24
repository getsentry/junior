import * as z from "zod";
import {
  pluginUserPageContentSchema,
  pluginUserPageCursorSchema,
  pluginUserPageFilterSchema,
  pluginUserPageQuerySchema,
} from "@sentry/junior-plugin-api";
import {
  readPluginUserPage,
  readPluginUserPageLinks,
} from "@/chat/plugin-hooks/user-pages";
import { throwApiError } from "@/operations/http";
import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
} from "@/operations/operation";
import { userPageListSchema } from "../schema/user-page";

const userPageInputSchema = z.object({
  pluginName: z.string().min(1),
  pageId: z.string().min(1),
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

export const listUserPagesOperation = defineOperation({
  name: "listUserPages",
  description: "List the plugin pages that you can open.",
  input: z.object({}),
  output: userPageListSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => ({
    pages: readPluginUserPageLinks(app, viewer),
  }),
  api: { method: "GET", path: "/api/user-pages" },
});

export const getUserPageOperation = defineOperation({
  name: "getUserPage",
  description: "Read one plugin page.",
  input: userPageInputSchema,
  output: pluginUserPageContentSchema,
  annotations: readAnnotations,
  run: async (viewer, { pageId, pluginName, q, ...query }, { app }) => {
    const page = await readPluginUserPage(app, {
      email: viewer.email,
      pageId,
      pluginName,
      query: { ...query, ...(q === undefined ? undefined : { query: q }) },
    });
    if (!page) throwApiError(404, "User page not found.");
    return page;
  },
  api: { method: "GET", path: "/api/user-pages/:pluginName/:pageId" },
});

export const userPageOperations: readonly SignedInOperation[] = [
  listUserPagesOperation,
  getUserPageOperation,
];
