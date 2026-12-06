/** Own the operations that list and read plugin user pages. */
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
} from "@/chat/plugins/user-pages";
import { throwApiError } from "../http";
import { defineOperation, type SignedInOperation } from "../operation";
import { userPageListSchema } from "../schema/user-page";

const readOnly = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: true,
} as const;

// The dashboard sends empty query values for unset filters.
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

/** List the plugin user pages that the viewer can open. */
export const listUserPagesOperation = defineOperation({
  name: "listUserPages",
  description: "List the plugin pages that you can open.",
  input: z.object({}),
  output: userPageListSchema,
  annotations: readOnly,
  run: async (viewer, _input, { app }) => ({
    pages: readPluginUserPageLinks(app, viewer),
  }),
  api: { method: "GET", path: "/api/user-pages" },
});

/** Read one page of a plugin user page. */
export const getUserPageOperation = defineOperation({
  name: "getUserPage",
  description: "Read one plugin page.",
  input: userPageInputSchema,
  output: pluginUserPageContentSchema,
  annotations: readOnly,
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

/** Every user page operation. */
export const userPageOperations: readonly SignedInOperation[] = [
  listUserPagesOperation,
  getUserPageOperation,
];
