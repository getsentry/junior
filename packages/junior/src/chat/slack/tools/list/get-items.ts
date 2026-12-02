import { listItems } from "@/chat/slack/tool-support/list/api";
import { slackListIdParam } from "@/chat/slack/tool-support/list/params";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { SLACK_TOOL_SOURCE } from "@/chat/slack/tool-support/tool-source";
import type { AppContext } from "@/app/context-types";
export const slackListGetItemsToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: SLACK_TOOL_SOURCE,
  description: "Read items from a Slack list.",
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: true,
  },
  inputSchema: z.object({
    list_id: slackListIdParam,
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(200)
      .describe("Maximum number of list items to return.")
      .optional(),
  }),
  outputSchema: juniorToolOutputSchema,
});

/** Create a tool that reads items from an explicit Slack list. */
export function createSlackListGetItemsTool(app: Pick<AppContext, "config">) {
  return zodTool({
    ...slackListGetItemsToolDefinition,
    execute: async ({ list_id, limit }) => {
      const resolvedLimit = limit ?? 100;
      const items = await listItems(app, list_id, resolvedLimit);

      return {
        list_id,
        items: items.map((item) => ({ id: item.id, fields: item.fields })),
      };
    },
  });
}
