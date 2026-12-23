import { slackFileTarget } from "@/chat/slack/channel-audience";
import { updateListItem } from "@/chat/slack/tool-support/list/api";
import {
  slackListIdParam,
  slackListItemIdParam,
} from "@/chat/slack/tool-support/list/params";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { createOperationKey } from "@/chat/tool-support/idempotency";
import type { ToolState } from "@/chat/tool-support/types";
import { SLACK_TOOL_SOURCE } from "@/chat/slack/tool-support/tool-source";
import type { AppContext } from "@/app/context-types";

const booleanInput = (description: string) =>
  z
    .preprocess(
      (value) => (value === "true" ? true : value === "false" ? false : value),
      z.boolean(),
    )
    .describe(description);

const updateListItemInputSchema = z.union([
  z.object({
    list_id: slackListIdParam,
    item_id: slackListItemIdParam,
    completed: booleanInput("Optional completion status update."),
    title: z.string().min(1).describe("Optional new item title.").optional(),
  }),
  z.object({
    list_id: slackListIdParam,
    item_id: slackListItemIdParam,
    completed: booleanInput("Optional completion status update.").optional(),
    title: z.string().min(1).describe("Optional new item title."),
  }),
]);

export const slackListUpdateItemToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: SLACK_TOOL_SOURCE,
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: false,
  },
  approvalMode: "review",
  description: "Update an item in a Slack list.",
  inputSchema: updateListItemInputSchema,
  outputSchema: juniorToolOutputSchema,
});

export function createSlackListUpdateItemTool(
  app: Pick<AppContext, "config">,
  state: ToolState,
) {
  return zodTool({
    ...slackListUpdateItemToolDefinition,
    guardian: async ({ list_id }) => ({
      target: await slackFileTarget(app, "list", list_id),
    }),
    execute: async ({ list_id, item_id, completed, title }) => {
      const operationKey = createOperationKey("slackListUpdateItem", {
        list_id: list_id,
        item_id,
        completed: completed ?? null,
        title: title ?? null,
      });
      const cached = state.getOperationResult<{
        list_id: string;
        item_id: string;
        completed?: boolean;
        title?: string;
      }>(operationKey);
      if (cached) {
        return {
          ...cached,
          deduplicated: true,
        };
      }

      const updated = await updateListItem(app, {
        listId: list_id,
        itemId: item_id,
        completed,
        title,
        listColumnMap: {},
      });

      const response = {
        list_id: list_id,
        item_id,
        completed,
        title,
        ...(updated.permalink ? { url: updated.permalink } : undefined),
      };
      await state.setOperationResult(operationKey, response);
      return response;
    },
  });
}
