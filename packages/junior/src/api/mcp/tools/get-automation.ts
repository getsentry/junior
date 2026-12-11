import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import {
  automationEditSchema,
  automationExecutionStatusSchema,
} from "@/automations/schema";
import { readViewerAutomationEdit } from "@/automations/edit";
import {
  readViewerAutomationExecutions,
  readViewerAutomationSummary,
  ViewerTaskNotFoundError,
} from "@/automations/read";
import { mcpAutomation, mcpAutomationSchema } from "../automation";
import {
  mcpToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

const RECENT_RUN_LIMIT = 10;

/**
 * Register `getAutomation`, which reads one Automation, its settings with
 * their revision, and its recent runs.
 */
export function registerGetAutomationTool(
  server: McpServer,
  { app, user }: McpToolContext,
): void {
  server.registerTool(
    "getAutomation",
    {
      title: "Get automation",
      description: `Get one automation, its exact settings and their revision, and its ${RECENT_RUN_LIMIT} newest runs. Pass the settings kind and revision to updateAutomation.`,
      inputSchema: {
        id: z.string().min(1).describe("Automation id from searchAutomations."),
      },
      outputSchema: {
        automation: mcpAutomationSchema,
        settings: automationEditSchema.describe(
          "The values that updateAutomation changes, with the revision that a change needs.",
        ),
        runs: z.array(
          z
            .object({
              executedAt: z.string(),
              status: automationExecutionStatusSchema,
              error: z.string().optional(),
              threadId: z.string().optional(),
              /** Deprecated: use `threadId`. */
              conversationId: z.string().optional().meta({ deprecated: true }),
            })
            .strict(),
        ),
      },
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
    },
    async ({ id }) => {
      try {
        const [automation, settings, list] = await Promise.all([
          readViewerAutomationSummary(app, user, id),
          readViewerAutomationEdit(app, user, id),
          readViewerAutomationExecutions(app, user, id),
        ]);
        if (!automation) return mcpToolError("Automation not found.");
        return mcpToolResult({
          automation: mcpAutomation(app, automation),
          settings,
          runs: list.executions
            .slice(0, RECENT_RUN_LIMIT)
            .map(({ threadId: conversationId, error, executedAt, status }) => ({
              executedAt,
              status,
              ...(error ? { error } : undefined),
              ...(conversationId
                ? { threadId: conversationId, conversationId }
                : undefined),
            })),
        });
      } catch (error) {
        if (error instanceof ViewerTaskNotFoundError) {
          return mcpToolError("Automation not found.");
        }
        throw error;
      }
    },
  );
}
