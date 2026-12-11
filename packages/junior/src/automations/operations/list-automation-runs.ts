import * as z from "zod";
import { decodePageCursor, encodePageCursor } from "@/api/page-cursor";
import { pageInputFields } from "@/api/schema/page";
import { readAutomationExecutions } from "@/automations/execution-stats";
import {
  resolveViewerTaskCandidate,
  ViewerTaskNotFoundError,
} from "@/automations/read";
import { defineOperation, readAnnotations } from "@/api/operation";
import {
  automationRunCursorSchema,
  automationRunHistorySchema,
} from "../schema";
import { automationIdInput } from "./agent-tool";
import { mapAutomationErrors } from "./errors";

/** List a page of the runs of one Automation. */
export const listAutomationRunsOperation = defineOperation({
  name: "listAutomationRuns",
  description:
    "List the runs of an automation, newest first, with the status, error, and conversation of each run. Pass a conversationId to getConversation to read what the run did.",
  input: z
    .object({
      ...automationIdInput,
      ...pageInputFields({ default: 25, max: 100 }),
    })
    .strict(),
  output: automationRunHistorySchema,
  annotations: readAnnotations,
  run: (viewer, { id, cursor, limit }, { app }) =>
    mapAutomationErrors(async () => {
      if (!(await resolveViewerTaskCandidate(app, viewer, id))) {
        throw new ViewerTaskNotFoundError();
      }
      const runs = await readAutomationExecutions(app, {
        automationId: id,
        limit: limit + 1,
        before: cursor
          ? decodePageCursor(
              automationRunCursorSchema,
              cursor,
              "Invalid automation run cursor.",
            )
          : undefined,
      });
      const page = runs.slice(0, limit);
      const last = page.at(-1);
      return {
        runs: page,
        nextCursor:
          runs.length > limit && last
            ? encodePageCursor(automationRunCursorSchema, {
                executedAtMs: Date.parse(last.executedAt),
                executionId: last.executionId,
              })
            : undefined,
      };
    }),
  api: { method: "GET", path: "/api/automations/:id/runs" },
  mcp: { title: "List automation runs", scope: "automations:read" },
});
