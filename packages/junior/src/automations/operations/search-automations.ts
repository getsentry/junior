import * as z from "zod";
import { decodePageCursor, encodePageCursor } from "@/api/page-cursor";
import { readTaskCandidates, readViewerAutomations } from "@/automations/read";
import {
  agentAutomationQuery,
  automationSearchInputSchema,
  automationToolContext,
} from "@/automations/tool-access";
import {
  automationSearchResultSchema,
  compactAutomation,
} from "@/automations/tool-support";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import type { Viewer } from "@/api/viewer";
import { throwApiError } from "@/api/http";
import { mcpAutomation, mcpAutomationSchema } from "@/api/mcp/automation";
import { attachAutomationMentions } from "../mentions";
import { defineOperation, readAnnotations } from "@/api/operation";
import { automationListPageSchema, automationListQuerySchema } from "../schema";
import { agentAutomationRead } from "./agent-tool";

/** Position after the last row of a `sort=activity` page. */
const automationListCursorSchema = z
  .object({
    activityAtMs: z.number().int().nonnegative(),
    id: z.string().min(1),
  })
  .strict();

// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- `shape` is the Zod object API.
const listQuery = automationListQuerySchema.shape;

/** Search the Automations that the viewer can see. */
export const searchAutomationsOperation = defineOperation({
  name: "searchAutomations",
  description:
    "Search the automations that you can see, newest first. An automation is a saved instruction or skill that runs on a schedule or on events.",
  input: automationListQuerySchema,
  output: automationListPageSchema,
  annotations: readAnnotations,
  run: async (viewer: Viewer, query, { app }) => {
    if (query.cursor && query.sort !== "activity") {
      throwApiError(400, "A cursor pages only sort=activity.");
    }
    const after = query.cursor
      ? decodePageCursor(
          automationListCursorSchema,
          query.cursor,
          "Invalid Automation list cursor.",
        )
      : undefined;
    const { next, ...list } = await readViewerAutomations(
      app,
      viewer,
      query,
      after,
    );
    return {
      ...list,
      automations: await attachAutomationMentions(
        app,
        app.sql,
        list.automations,
      ),
      ...(next
        ? { nextCursor: encodePageCursor(automationListCursorSchema, next) }
        : undefined),
    };
  },
  api: { method: "GET", path: "/api/automations" },
  mcp: {
    title: "Search automations",
    scope: "automations:read",
    input: {
      schema: z
        .object({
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
        })
        .strict(),
      toInput: (input) => input,
    },
    output: {
      schema: z
        .object({
          automations: z.array(mcpAutomationSchema),
          total: z.number().int().describe("Matches across every page."),
        })
        .strict(),
      toOutput: ({ automations, total }, { app }) => ({
        automations: automations.map((automation) =>
          mcpAutomation(app, automation),
        ),
        total: total ?? automations.length,
      }),
    },
  },
  agent: {
    ...agentAutomationRead,
    description:
      "List and search scheduled and event automations. It finds the requester's automations, automations in public channels, and automations that deliver to this conversation. Each result says whether the requester is the creator (is_creator); only the creator can change its credential use. For an event automation, warn when trigger.available is false and explain trigger.problems: the automation stays stored, but a plugin no longer supports its resource type, an event, or a filter. Update the trigger to fix it.",
    input: {
      schema: automationSearchInputSchema,
      toInput: (input, context) =>
        agentAutomationQuery(automationToolContext(context), input),
    },
    output: {
      schema: automationSearchResultSchema,
      // The agent result reads each stored Automation for its compact form.
      toOutput: async ({ automations, total }, { app }, viewer) => {
        const catalog = buildEventCatalog(app);
        const candidates = await readTaskCandidates(
          app,
          viewer,
          automations.map((automation) => automation.id),
        );
        return {
          automations: candidates.map((candidate) =>
            compactAutomation(app, candidate, catalog),
          ),
          truncated: (total ?? 0) > automations.length,
        };
      },
    },
  },
});
