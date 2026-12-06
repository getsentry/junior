/** Own the search operation that the command palette reads. */
import { omniSearch } from "@/chat/omni-search/search";
import { defineOperation, type SignedInOperation } from "../operation";
import { searchQuerySchema, searchReportSchema } from "../schema/search";

/**
 * Search the named sources with one request, and return one group for each
 * source. The command palette reads it while a person types.
 */
export const searchOperation = defineOperation({
  name: "omniSearch",
  description: "Search your inbox items, automations, memories, and to-dos.",
  input: searchQuerySchema,
  output: searchReportSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    readOnlyHint: true,
  },
  run: async (viewer, { q, sources }, { app }) =>
    await omniSearch(app, { sources, text: q, viewer }),
  api: { method: "GET", path: "/api/search" },
});

/** Every search operation. */
export const searchOperations: readonly SignedInOperation[] = [searchOperation];
