import { omniSearch } from "@/chat/omni-search/search";
import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
} from "@/operations/operation";
import { searchQuerySchema, searchReportSchema } from "../schema/search";

export const searchOperation = defineOperation({
  name: "omniSearch",
  description: "Search your inbox items, automations, memories, and to-dos.",
  input: searchQuerySchema,
  output: searchReportSchema,
  annotations: readAnnotations,
  run: async (viewer, { q, sources }, { app }) =>
    await omniSearch(app, { sources, text: q, viewer }),
  api: { method: "GET", path: "/api/search" },
});

export const searchOperations: readonly SignedInOperation[] = [searchOperation];
