import { slackFileTarget } from "@/chat/slack/channel-audience";
import { addListItems } from "@/chat/slack/tool-support/list/api";
import { slackListIdParam } from "@/chat/slack/tool-support/list/params";
import {
  parseRequiredSlackUserIdParam,
  slackUserIdParam,
} from "@/chat/slack/id-param";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { createOperationKey } from "@/chat/tool-support/idempotency";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolState } from "@/chat/tool-support/types";
import { SLACK_TOOL_SOURCE } from "@/chat/slack/tool-support/tool-source";
import type { AppContext } from "@/app/context-types";

export const slackListAddItemsToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: SLACK_TOOL_SOURCE,
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
    readOnlyHint: false,
  },
  approvalMode: "review",
  description: "Add tasks to a Slack list.",
  inputSchema: z.object({
    list_id: slackListIdParam,
    items: z
      .array(z.string().min(1))
      .min(1)
      .max(25)
      .describe("List item titles to create."),
    assignee_user_id: slackUserIdParam(
      "Optional Slack user ID assigned to all created items.",
    ).optional(),
    due_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .describe("Optional due date in YYYY-MM-DD format.")
      .optional(),
  }),
  outputSchema: juniorToolOutputSchema,
});

export function createSlackListAddItemsTool(
  app: Pick<AppContext, "config">,
  state: ToolState,
) {
  return zodTool({
    ...slackListAddItemsToolDefinition,
    guardian: async ({ list_id }) => ({
      target: await slackFileTarget(app, "list", list_id),
    }),
    execute: async ({ list_id, items, assignee_user_id, due_date }) => {
      const parsedAssigneeUserId =
        assignee_user_id === undefined
          ? undefined
          : parseRequiredSlackUserIdParam("assignee_user_id", assignee_user_id);
      if (parsedAssigneeUserId?.ok === false) {
        throw new ToolInputError(parsedAssigneeUserId.error);
      }

      const operationKey = createOperationKey("slackListAddItems", {
        list_id: list_id,
        items,
        assignee_user_id: parsedAssigneeUserId?.value ?? null,
        due_date: due_date ?? null,
      });
      const cached = state.getOperationResult<{
        list_id: string;
        created_item_ids: string[];
        created_count: number;
      }>(operationKey);
      if (cached) {
        return {
          ...cached,
          deduplicated: true,
        };
      }

      const result = await addListItems(app, {
        listId: list_id,
        titles: items,
        assigneeUserId: parsedAssigneeUserId?.value,
        dueDate: due_date,
      });

      const response = {
        list_id: list_id,
        created_item_ids: result.createdItemIds,
        created_count: result.createdItemIds.length,
        ...(result.permalink ? { url: result.permalink } : undefined),
      };
      await state.setOperationResult(operationKey, response);
      return response;
    },
  });
}
