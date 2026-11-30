import { getAppContext } from "@/app/context";
import type { AppContext } from "@/app/context-types";
import { inArray } from "drizzle-orm";
import * as z from "zod";
import type { PluginEmbedder } from "@sentry/junior-plugin-api";
import { readRootAutomationRun } from "@/chat/automations/conversation-run";
import { AUTOMATIONS_TOOL_SOURCE } from "@/chat/automations/tool-source";
import { searchConversations } from "@/chat/conversations/search";
import { getDashboardConversationLink } from "@/chat/dashboard-link";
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
    conversation_id: z
      .string()
      .min(1)
      .describe(
        "Run conversation ID. Pass it to searchConversationEvents to read what the run posted.",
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

/**
 * Create the read-only tool that lists the runs of one Automation: by
 * default the Automation that the Conversation's root is a run of. It finds
 * runs with the Conversation search, so it follows its access rule, and it
 * never lists the requester's own run.
 */
export function createListAutomationRunsTool(context: {
  app: Pick<AppContext, "config" | "plugins" | "state">;
  conversationId: string;
  db: JuniorDatabase;
  /** Embeds a query to also match summaries by meaning. */
  embedder?: PluginEmbedder;
}) {
  return zodTool({
    ...listAutomationRunsToolDefinition,
    async execute(input) {
      const automationId =
        input.automation_id ??
        (await readRootAutomationRun(getAppContext(), context.conversationId))
          ?.automationId;
      if (!automationId) {
        throw new ToolInputError(
          "This conversation is not a run of an automation. Pass `automation_id`; searchAutomations finds it.",
        );
      }
      const { db } = context;
      const matches = await searchConversations(context.app, db, {
        ...(context.embedder ? { embedder: context.embedder } : undefined),
        requesterConversationId: context.conversationId,
        search: {
          ...(input.after ? { afterMs: Date.parse(input.after) } : undefined),
          automationId,
          // Run history does not depend on who archived a run.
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
                conversationId: juniorAutomationRuns.conversationId,
                startedAtMs: juniorAutomationRuns.startedAtMs,
                status: juniorAutomationRuns.status,
              })
              .from(juniorAutomationRuns)
              .where(
                inArray(
                  juniorAutomationRuns.conversationId,
                  matches.map((match) => match.conversationId),
                ),
              )
          : [];
      const runs = new Map(rows.map((row) => [row.conversationId, row]));
      return {
        runs: matches.flatMap((match) => {
          const run = runs.get(match.conversationId);
          if (!run) return [];
          const url = getDashboardConversationLink(
            getAppContext(),
            match.conversationId,
          );
          const runAtMs =
            run.startedAtMs ?? run.completedAtMs ?? match.updatedAtMs;
          return [
            {
              conversation_id: match.conversationId,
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
