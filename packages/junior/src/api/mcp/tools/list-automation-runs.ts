import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import { automationExecutionSchema } from "@/api/schema/automation";
import { readAutomationExecutions } from "@/chat/automations/execution-stats";
import { resolveViewerTaskCandidate } from "@/chat/automations/read";
import {
  mcpToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

/** Register `listAutomationRuns`, which lists the runs of one Automation. */
export function registerListAutomationRunsTool(
  server: McpServer,
  { app, user }: McpToolContext,
): void {
  server.registerTool(
    "listAutomationRuns",
    {
      title: "List automation runs",
      description:
        "List the runs of one automation, newest first, with the status, error, and conversation of each run. Pass a conversationId to getConversation to read what the run did.",
      inputSchema: {
        id: z.string().min(1).describe("Automation id from searchAutomations."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_LIMIT)
          .default(DEFAULT_LIMIT)
          .describe(
            `Maximum runs. Default ${DEFAULT_LIMIT}; max ${MAX_LIMIT}.`,
          ),
      },
      outputSchema: {
        runs: z.array(automationExecutionSchema),
        truncated: z.boolean().describe("True when older runs exist."),
      },
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
    },
    async ({ id, limit }) => {
      if (!(await resolveViewerTaskCandidate(app, user, id))) {
        return mcpToolError("Automation not found.");
      }
      const runs = await readAutomationExecutions(app, {
        automationId: id,
        limit: limit + 1,
      });
      return mcpToolResult({
        runs: runs.slice(0, limit),
        truncated: runs.length > limit,
      });
    },
  );
}
