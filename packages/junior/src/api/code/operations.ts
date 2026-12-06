/** Own the operations that read code analytics. */
import * as z from "zod";
import { throwApiError } from "../http";
import { defineOperation, type SignedInOperation } from "../operation";
import {
  codeChangeSearchQuerySchema,
  codeChangeSearchReportSchema,
  codeOverviewReportSchema,
  codeRepositoryIdFields,
  codeRepositoryQuerySchema,
  codeRepositoryReportSchema,
} from "../schema/code";
import { readCodeOverview } from "./overview";
import { readCodeRepository } from "./repository";
import { readCodeChangeSearchFromSql } from "./search.query";

const readOnly = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: true,
} as const;

/** Read code activity across the tracked repositories. */
export const getCodeOverviewOperation = defineOperation({
  name: "getCodeOverview",
  description: "Read code activity across the tracked repositories.",
  input: z.object({}),
  output: codeOverviewReportSchema,
  annotations: readOnly,
  run: async (_viewer, _input, { app }) =>
    await readCodeOverview(app, app.sql.db()),
  api: { method: "GET", path: "/api/code" },
});

/** Find tracked code changes that a Message can link to. */
export const searchCodeChangesOperation = defineOperation({
  name: "searchCodeChanges",
  description: "Find tracked code changes that a message can link to.",
  input: codeChangeSearchQuerySchema,
  output: codeChangeSearchReportSchema,
  annotations: readOnly,
  run: async (viewer, { q }, { app }) => ({
    changes: await readCodeChangeSearchFromSql(app, app.sql.db(), q, viewer.id),
  }),
  api: { method: "GET", path: "/api/code/changes/search" },
});

/** Read code activity, changes, and Workspaces for one repository. */
export const getCodeRepositoryOperation = defineOperation({
  name: "getCodeRepository",
  description: "Read code activity and changes for one repository.",
  input: codeRepositoryQuerySchema.safeExtend(codeRepositoryIdFields),
  output: codeRepositoryReportSchema,
  annotations: readOnly,
  run: async (_viewer, { repositoryId, state }, { app }) => {
    const report = await readCodeRepository(app, app.sql.db(), repositoryId, {
      state,
    });
    if (!report) throwApiError(404, "Repository not found.");
    return report;
  },
  api: { method: "GET", path: "/api/code/repositories/:repositoryId" },
});

/** Every code analytics operation. */
export const codeOperations: readonly SignedInOperation[] = [
  getCodeOverviewOperation,
  searchCodeChangesOperation,
  getCodeRepositoryOperation,
];
