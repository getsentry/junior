import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { inArray } from "drizzle-orm";
import * as z from "zod";
import type { PluginEmbedder } from "@sentry/junior-plugin-api";
import { readRootAutomationRun } from "@/threads/automation-run";
import { AUTOMATIONS_TOOL_SOURCE } from "@/automations/tool-source";
import { searchThreads } from "@/threads/search";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import type { JuniorDatabase } from "@/db/db";
import { juniorAutomationRuns } from "@/db/schema";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 25;

const RUN_STATUSES = [
  "pending",
  "running",
  "completed",
  "failed",
  "blocked",
  "skipped",
] as const;

const runResultSchema = z
  .object({
    thread_id: z
      .string()
      .min(1)
      .describe(
        "Run conversation ID. Pass it to searchThreadEvents to read what the run posted.",
      ),
    run_at: z.string().describe("When the run started, else when it ended"),
    status: z.enum(RUN_STATUSES),
    summary: z
      .string()
      .optional()
      .describe("What the run was asked and what happened"),
    title: z.string().optional(),
    url: z.string().url().optional().describe("Link to the run"),
  })
  .strict();

export const listAutomationRunsToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: AUTOMATIONS_TOOL_SOURCE,
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: true,
  },
  description:
    "Return the past runs of one automation in every channel, with what each run did, newest first, or best match first for a query. By default it returns the other runs of the automation that this conversation is a run of. It returns only runs in conversations that you may read.",
  inputSchema: z
    .object({
      automation_id: z
        .string()
        .trim()
        .min(1)
        .nullable()
        .optional()
        .describe(
          "Automation ID, from searchAutomations. Omit in a run of an automation, or a child agent of one, for that automation's other runs. Required elsewhere.",
        ),
      query: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .nullable()
        .optional()
        .describe("Words or meaning to match in each run's title or summary."),
      after: z
        .string()
        .datetime()
        .nullable()
        .optional()
        .describe("Only runs with activity at or after this timestamp."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(MAX_LIMIT)
        .nullable()
        .optional()
        .describe(`Maximum runs. Default ${DEFAULT_LIMIT}; max ${MAX_LIMIT}.`),
    })
    .strict(),
  outputSchema: z.object({ runs: z.array(runResultSchema) }),
});

export function createListAutomationRunsTool(context: {
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">;
  threadId: string;
  db: JuniorDatabase;
  embedder?: PluginEmbedder;
}) {
  return zodTool({
    ...listAutomationRunsToolDefinition,
    async execute(input) {
      const automationId =
        input.automation_id ??
        (await readRootAutomationRun(context.app, context.threadId))
          ?.automationId;
      if (!automationId) {
        throw new ToolInputError(
          "This conversation is not a run of an automation. Pass `automation_id`; searchAutomations finds it.",
        );
      }
      const { db } = context;
      const matches = await searchThreads(context.app, db, {
        ...(context.embedder ? { embedder: context.embedder } : undefined),
        requesterThreadId: context.threadId,
        search: {
          ...(input.after ? { afterMs: Date.parse(input.after) } : undefined),
          automationId,
          includeArchived: true,
          limit: input.limit ?? DEFAULT_LIMIT,
          ...(input.query ? { query: input.query } : undefined),
          rootsOnly: true,
        },
      });
      const rows =
        matches.length > 0
          ? await db
              .select({
                completedAtMs: juniorAutomationRuns.completedAtMs,
                threadId: juniorAutomationRuns.threadId,
                startedAtMs: juniorAutomationRuns.startedAtMs,
                status: juniorAutomationRuns.status,
              })
              .from(juniorAutomationRuns)
              .where(
                inArray(
                  juniorAutomationRuns.threadId,
                  matches.map((match) => match.threadId),
                ),
              )
          : [];
      const runs = new Map(rows.map((row) => [row.threadId, row]));
      return {
        runs: matches.flatMap((match) => {
          const run = runs.get(match.threadId);
          if (!run) return [];
          const url = getDashboardThreadLink(context.app, match.threadId);
          const runAtMs =
            run.startedAtMs ?? run.completedAtMs ?? match.updatedAtMs;
          return [
            {
              thread_id: match.threadId,
              run_at: new Date(runAtMs).toISOString(),
              status: run.status,
              ...(match.summary ? { summary: match.summary } : undefined),
              ...(match.title ? { title: match.title } : undefined),
              ...(url ? { url } : undefined),
            },
          ];
        }),
      };
    },
  });
}
