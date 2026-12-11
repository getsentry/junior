import * as z from "zod";
import { defineOperation, readAnnotations } from "@/api/operation";
import { agentSystemRead } from "@/api/system/agent-tool";
import { microUsdToUsd, usdToMicroUsd } from "@/db/micro-usd";
import {
  threadStatsReportSchema,
  type ThreadStatsReport,
} from "../schema/stats";
import { readThreadStats } from "../stats";

// The agent gets the last 30 days one by one. All 90 days, with the hour
// buckets, are bigger than one tool result.
const AGENT_DAYS = 30;

const usd = z.number();
const count = z.number().int().nonnegative();

const agentDaySchema = z
  .object({
    date: z.string(),
    conversations: count,
    cost_usd: usd.describe("Model spend of every Turn on the day."),
    tokens: count,
    person_cost_usd: usd.describe(
      "Spend in Turns that a verified person sent.",
    ),
    people: count.describe("Verified people with a Turn on the day."),
    median_person_cost_usd: usd
      .nullable()
      .describe("Median spend of one active person. Null with no person."),
    automation_cost_usd: usd.describe("Spend in Automation runs."),
    event_cost_usd: usd.describe(
      "Spend in other Turns of Conversations that a verified person started.",
    ),
    other_cost_usd: usd.describe("Spend in every other Turn."),
    guardian_cost_usd: usd.describe("Spend of Guardian action reviews."),
    merged_code_changes: count,
  })
  .strict();

const sumUsd = (values: readonly (number | undefined)[]) =>
  microUsdToUsd(
    values.reduce<number>((sum, value) => sum + usdToMicroUsd(value ?? 0), 0),
  );

function agentStats(report: ThreadStatsReport) {
  const spend = new Map(report.personSpendDays.map((day) => [day.date, day]));
  const guardian = new Map(
    report.guardian.metricDays.map((day) => [day.date, day]),
  );
  return {
    window_start: report.windowStart,
    window_end: report.windowEnd,
    totals: {
      conversations: report.metricDays.reduce(
        (sum, day) => sum + day.conversations,
        0,
      ),
      cost_usd: sumUsd(report.metricDays.map((day) => day.costUsd)),
      guardian_cost_usd: report.guardian.costUsd ?? 0,
      merged_code_changes: report.metricDays.reduce(
        (sum, day) => sum + (day.mergedCodeChanges ?? 0),
        0,
      ),
    },
    days: report.metricDays.slice(-AGENT_DAYS).map((day) => {
      const person = spend.get(day.date);
      return {
        date: day.date,
        conversations: day.conversations,
        cost_usd: day.costUsd ?? 0,
        tokens: day.tokens ?? 0,
        person_cost_usd: person?.personCostUsd ?? 0,
        people: person?.people ?? 0,
        median_person_cost_usd: person?.medianPersonCostUsd ?? null,
        automation_cost_usd: person?.automationCostUsd ?? 0,
        event_cost_usd: person?.eventCostUsd ?? 0,
        other_cost_usd: person?.otherCostUsd ?? 0,
        guardian_cost_usd: guardian.get(day.date)?.costUsd ?? 0,
        merged_code_changes: day.mergedCodeChanges ?? 0,
      };
    }),
  };
}

/** Read Conversation activity and model spend, for the System page. */
export const getThreadStatsOperation = defineOperation({
  name: "getConversationStats",
  description:
    "Read Conversation activity, model spend, and Guardian activity for the recent UTC days and hours.",
  input: z.object({}),
  output: threadStatsReportSchema,
  annotations: readAnnotations,
  run: async (_viewer, _input, { app, waitUntil }) =>
    await readThreadStats({ app, waitUntil }),
  api: { method: "GET", path: "/api/conversations/stats" },
  agent: {
    ...agentSystemRead,
    description: `Read this deployment's model spend in US dollars: totals for the last 90 UTC days, and for each of the last ${AGENT_DAYS} days the spend split by who started the work, Guardian spend, Conversations, tokens, and merged code changes.`,
    output: {
      schema: z
        .object({
          window_start: z.string().describe("First UTC day of the totals."),
          window_end: z.string().describe("Last UTC day, today."),
          totals: z
            .object({
              conversations: count,
              cost_usd: usd,
              guardian_cost_usd: usd,
              merged_code_changes: count,
            })
            .strict(),
          days: z.array(agentDaySchema),
        })
        .strict(),
      toOutput: agentStats,
    },
  },
});
