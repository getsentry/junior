import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import { automationListQuerySchema } from "@/api/schema/automation";
import { readViewerAutomations } from "@/chat/automations/read";
import { mcpAutomation, mcpAutomationSchema } from "../automation";
import { mcpToolResult, type McpToolContext } from "../tool-context";

/** Register `searchAutomations`, which searches the Automations the user can see. */
export function registerSearchAutomationsTool(
  server: McpServer,
  { app, user }: McpToolContext,
): void {
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- `shape` is the Zod object API.
  const listQuery = automationListQuerySchema.shape;
  server.registerTool(
    "searchAutomations",
    {
      title: "Search automations",
      description:
        "Search the automations that you can see, newest first. An automation is a saved instruction or skill that runs on a schedule or on events.",
      inputSchema: {
        q: listQuery.q.describe(
          "Text to search for in titles, instructions, and skill names.",
        ),
        scope: z
          .enum(["all", "mine", "public", "attention"])
          .default("all")
          .describe(
            "`mine` lists the ones you created. `public` lists the ones in public channels. `attention` lists the ones that are blocked, cannot run, or had a problem in their last run.",
          ),
        type: listQuery.type.describe(
          "`scheduled` lists the ones with a schedule, `event` the ones that run on events.",
        ),
        state: listQuery.state.describe(
          "`active`, `blocked`, `paused`, or `completed` lists the ones in that state. `unavailable` lists event automations whose trigger a plugin no longer supports.",
        ),
        destination: listQuery.destination.describe(
          "Only automations that deliver to this destination, by the destinationId of a result.",
        ),
        skill: listQuery.skill.describe(
          "Only automations that run this skill, by exact name.",
        ),
        page: listQuery.page.describe("Page number, from 1."),
      },
      outputSchema: {
        automations: z.array(mcpAutomationSchema),
        total: z.number().int().describe("Matches across every page."),
      },
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
    },
    async ({ destination, page, q, scope, skill, state, type }) => {
      const list = await readViewerAutomations(
        app,
        user,
        // oxlint-disable-next-line junior/no-response-schema-parse -- Request input: MCP tool arguments, and the schema sets defaults.
        automationListQuerySchema.parse({
          destination,
          page,
          q,
          scope,
          skill,
          state,
          type,
        }),
      );
      return mcpToolResult({
        automations: list.automations.map((automation) =>
          mcpAutomation(app, automation),
        ),
        total: list.total,
      });
    },
  );
}
