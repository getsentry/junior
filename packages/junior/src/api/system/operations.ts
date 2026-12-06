/** Own the operations behind the System pages: skills, plugins, and stats. */
import * as z from "zod";
import {
  pluginOperationalReportFeedSchema,
  skillDetailReportSchema,
} from "@/reporting-schema";
import {
  readPluginOperationalReportFeed,
  readSkillDetailReport,
} from "@/reporting";
import { throwApiError } from "../http";
import { defineOperation, type SignedInOperation } from "../operation";
import { statsReportSchema } from "../schema/stats";
import { readStatsReport } from "../stats";

const readOnly = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: true,
} as const;

/** Read one skill with its SKILL.md body. */
export const getSkillOperation = defineOperation({
  name: "getSkill",
  description: "Read one skill with its SKILL.md body, without frontmatter.",
  input: z.object({ name: z.string().min(1) }),
  output: skillDetailReportSchema,
  annotations: readOnly,
  run: async (_viewer, { name }, { app }) => {
    const skill = await readSkillDetailReport(app, name);
    if (!skill) throwApiError(404, "Skill not found.");
    return skill;
  },
  api: { method: "GET", path: "/api/skills/:name" },
});

/** Read the operational reports of the loaded plugins. */
export const getPluginReportsOperation = defineOperation({
  name: "getPluginReports",
  description: "Read the operational reports of the loaded plugins.",
  input: z.object({}),
  output: pluginOperationalReportFeedSchema,
  annotations: readOnly,
  run: async (_viewer, _input, { app }) =>
    await readPluginOperationalReportFeed(app),
  api: { method: "GET", path: "/api/plugin-reports" },
});

/** Read the named daily counters. */
export const getStatsOperation = defineOperation({
  name: "getStats",
  description: "Read the named daily counters for the recent UTC days.",
  input: z.object({}),
  output: statsReportSchema,
  annotations: readOnly,
  run: async (_viewer, _input, { app }) => await readStatsReport(app),
  api: { method: "GET", path: "/api/stats" },
});

/** The System operations, as REST and MCP see them. */
export const systemOperations: readonly SignedInOperation[] = [
  getSkillOperation,
  getPluginReportsOperation,
  getStatsOperation,
];
