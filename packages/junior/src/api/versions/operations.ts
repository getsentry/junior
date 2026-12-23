import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
} from "@/operations/operation";
import { versionsQuerySchema, versionsSchema } from "../schema/versions";
import { readVersions } from "./read";

export const getVersionsOperation = defineOperation({
  name: "getVersions",
  description:
    "Read the change tokens of the dashboard reads, so a client can tell which reads to refresh.",
  input: versionsQuerySchema,
  output: versionsSchema,
  annotations: readAnnotations,
  run: async (viewer, input, { app }) =>
    await readVersions(app.sql.db(), viewer, input),
  api: {
    method: "GET",
    path: "/api/versions",
    headers: { "cache-control": "private, no-store" },
  },
});

export const versionOperations: readonly SignedInOperation[] = [
  getVersionsOperation,
];
