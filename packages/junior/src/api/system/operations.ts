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
import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
} from "../operation";
import { type StatReport, statsReportSchema } from "../schema/stats";
import { readStatsReport } from "../stats";
import { agentSystemRead } from "./agent-tool";

/** Read one skill with its SKILL.md body. */
export const getSkillOperation = defineOperation({
  name: "getSkill",
  description: "Read one skill with its SKILL.md body, without frontmatter.",
  input: z.object({ name: z.string().min(1) }),
  output: skillDetailReportSchema,
  annotations: readAnnotations,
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
  annotations: readAnnotations,
  run: async (_viewer, _input, { app }) =>
    await readPluginOperationalReportFeed(app),
  api: { method: "GET", path: "/api/plugin-reports" },
});

const agentCounterSchema = z
  .object({
    namespace: z.string(),
    metric: z.string(),
    name: z.string(),
    total: z.number().int().nonnegative(),
    by_date: z
      .record(z.string(), z.number().int().nonnegative())
      .describe("Count of each UTC day with a count."),
  })
  .strict();

// One entry per counter, not one per day, keeps 90 days in one tool result.
function agentCounters(stats: readonly StatReport[]) {
  const counters = new Map<string, z.output<typeof agentCounterSchema>>();
  for (const { count, date, metric, name, namespace } of stats) {
    const key = JSON.stringify([namespace, metric, name]);
    const counter = counters.get(key) ?? {
      namespace,
      metric,
      name,
      total: 0,
      by_date: {},
    };
    counter.total += count;
    counter.by_date[date] = count;
    counters.set(key, counter);
  }
  return [...counters.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, counter]) => counter);
}

/** Read the named daily counters. */
export const getStatsOperation = defineOperation({
  name: "getStats",
  description: "Read the named daily counters for the recent UTC days.",
  input: z.object({}),
  output: statsReportSchema,
  annotations: readAnnotations,
  run: async (_viewer, _input, { app }) => await readStatsReport(app),
  api: { method: "GET", path: "/api/stats" },
  agent: {
    ...agentSystemRead,
    description:
      "Read this deployment's named daily counters for the last 90 UTC days, such as skill loads, Workspace switches, and cache warming savings. Each counter has a total and its count on each day. A metric that ends in _micro_usd counts millionths of a US dollar.",
    output: {
      schema: z
        .object({
          window_start: z.string().describe("First UTC day, YYYY-MM-DD."),
          window_end: z.string().describe("Last UTC day, YYYY-MM-DD."),
          counters: z.array(agentCounterSchema),
        })
        .strict(),
      toOutput: ({ stats, windowEnd, windowStart }) => ({
        window_start: windowStart,
        window_end: windowEnd,
        counters: agentCounters(stats),
      }),
    },
  },
});

/** The System operations, as REST and MCP see them. */
export const systemOperations: readonly SignedInOperation[] = [
  getSkillOperation,
  getPluginReportsOperation,
  getStatsOperation,
];
