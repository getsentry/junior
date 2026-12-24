import * as z from "zod";
import { throwApiError } from "@/operations/http";
import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
} from "@/operations/operation";
import {
  codeChangeSearchQuerySchema,
  codeChangeSearchReportSchema,
  codeOverviewReportSchema,
  codeRepositoryIdFields,
  codeRepositoryQuerySchema,
  codeRepositoryReportSchema,
} from "@/chat/code/schema";
import { readCodeOverview } from "@/chat/code/overview";
import { readCodeRepository } from "./repository";
import { readCodeChangeSearchFromSql } from "./search.query";

export const getCodeOverviewOperation = defineOperation({
  name: "getCodeOverview",
  description: "Read code activity across the tracked repositories.",
  input: z.object({}),
  output: codeOverviewReportSchema,
  annotations: readAnnotations,
  run: async (_viewer, _input, { app }) =>
    await readCodeOverview(app, app.sql.db()),
  api: { method: "GET", path: "/api/code" },
});

export const searchCodeChangesOperation = defineOperation({
  name: "searchCodeChanges",
  description: "Find tracked code changes that a message can link to.",
  input: codeChangeSearchQuerySchema,
  output: codeChangeSearchReportSchema,
  annotations: readAnnotations,
  run: async (viewer, { q }, { app }) => ({
    changes: await readCodeChangeSearchFromSql(app, app.sql.db(), q, viewer.id),
  }),
  api: { method: "GET", path: "/api/code/changes/search" },
});

export const getCodeRepositoryOperation = defineOperation({
  name: "getCodeRepository",
  description: "Read code activity and changes for one repository.",
  input: codeRepositoryQuerySchema.safeExtend(codeRepositoryIdFields),
  output: codeRepositoryReportSchema,
  annotations: readAnnotations,
  run: async (_viewer, { repositoryId, state }, { app }) => {
    const report = await readCodeRepository(app, app.sql.db(), repositoryId, {
      state,
    });
    if (!report) throwApiError(404, "Repository not found.");
    return report;
  },
  api: { method: "GET", path: "/api/code/repositories/:repositoryId" },
});

export const codeOperations: readonly SignedInOperation[] = [
  getCodeOverviewOperation,
  searchCodeChangesOperation,
  getCodeRepositoryOperation,
];
