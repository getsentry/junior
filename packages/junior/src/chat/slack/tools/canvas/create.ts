import { logError } from "@/chat/logging";
import { slackChannelTarget } from "@/chat/slack/channel-audience";
import { isConversationScopedChannel } from "@/chat/slack/client";
import { createCanvas } from "@/chat/slack/tool-support/canvas/api";
import type { SlackToolContext } from "@/chat/slack/tool-support/context";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { createOperationKey } from "@/chat/tool-support/idempotency";
import type { ToolState } from "@/chat/tool-support/types";
import { SLACK_TOOL_SOURCE } from "@/chat/slack/tool-support/tool-source";
import type { AppContext } from "@/app/context-types";

/**
 * Create a tool that provisions a new Slack canvas in the active channel.
 *
 * @runBuilt slackCanvasCreate
 */
export function createSlackCanvasCreateTool(
  app: Pick<AppContext, "config">,
  context: SlackToolContext,
  state: ToolState,
) {
  return zodTool({
    exposure: "deferred",
    source: SLACK_TOOL_SOURCE,
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false,
    },
    approvalMode: "review",
    guardian: async () =>
      context.destinationChannelId
        ? {
            target: await slackChannelTarget(app, context.destinationChannelId),
          }
        : undefined,
    description: "Create a Slack canvas in the active channel.",
    inputSchema: z.object({
      title: z.string().min(1).max(160).describe("Canvas title."),
      markdown: z.string().min(1).describe("Canvas markdown body content."),
    }),
    outputSchema: juniorToolOutputSchema,
    execute: async ({ title, markdown }) => {
      const targetChannelId = context.destinationChannelId;
      if (!isConversationScopedChannel(targetChannelId)) {
        logError("slack.canvas.create.context_invalid", {
          "gen_ai.tool.name": "slackCanvasCreate",
          "messaging.destination.name": targetChannelId ?? "none",
          "app.slack.canvas.has_channel_context": Boolean(targetChannelId),
        });
        throw new Error(
          "Cannot create a canvas without an active assistant channel context (C/G/D).",
        );
      }
      const operationKey = createOperationKey("slackCanvasCreate", {
        title,
        markdown,
        channel_id: targetChannelId ?? null,
      });
      const cached = state.getOperationResult<{
        canvas_id: string;
        url: string | undefined;
        summary: string;
      }>(operationKey);
      if (cached) {
        return {
          ...cached,
          deduplicated: true,
        };
      }

      const created = await createCanvas(app, {
        title,
        markdown,
        channelId: targetChannelId,
      });
      const response = {
        canvas_id: created.canvasId,
        url: created.permalink,
        summary: `Created canvas ${created.canvasId}`,
      };
      await state.setOperationResult(operationKey, response);
      return response;
    },
  });
}
