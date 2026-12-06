/** Own the operation that reads the change tokens of the dashboard reads. */
import { defineOperation, type SignedInOperation } from "../operation";
import { versionsQuerySchema, versionsSchema } from "../schema/versions";
import { readVersions } from "./read";

/** Read the change tokens of the dashboard reads in one poll. */
export const getVersionsOperation = defineOperation({
  name: "getVersions",
  description:
    "Read the change tokens of the dashboard reads, so a client can tell which reads to refresh.",
  input: versionsQuerySchema,
  output: versionsSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    readOnlyHint: true,
  },
  run: async (viewer, input, { app }) =>
    await readVersions(app.sql.db(), viewer, input),
  api: {
    method: "GET",
    path: "/api/versions",
    headers: { "cache-control": "private, no-store" },
  },
});

/** The version operations, as REST and MCP see them. */
export const versionOperations: readonly SignedInOperation[] = [
  getVersionsOperation,
];
