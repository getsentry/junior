import { slackFileTarget } from "@/chat/slack/channel-audience";
import { writeCanvasMarkdown } from "@/chat/slack/tool-support/canvas/api";
import {
  resolveCanvasTarget,
  slackCanvasRefParam,
} from "@/chat/slack/tool-support/canvas/context";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { createOperationKey } from "@/chat/tool-support/idempotency";
import type { ToolState } from "@/chat/tool-support/types";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { SLACK_TOOL_SOURCE } from "@/chat/slack/tool-support/tool-source";
import type { AppContext } from "@/app/context-types";

export const slackCanvasWriteToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: SLACK_TOOL_SOURCE,
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: false,
  },
  approvalMode: "review",
  description: "Replace the full markdown body of a Slack canvas.",
  inputSchema: z.object({
    canvas: slackCanvasRefParam,
    content: z.string().describe("UTF-8 markdown content to write."),
  }),
  outputSchema: juniorToolOutputSchema,
});

export function createSlackCanvasWriteTool(
  app: Pick<AppContext, "config">,
  state: ToolState,
) {
  return zodTool({
    ...slackCanvasWriteToolDefinition,
    guardian: async ({ canvas }) => {
      const target = resolveCanvasTarget(canvas);
      return target.ok
        ? { target: await slackFileTarget(app, "canvas", target.canvasId) }
        : undefined;
    },
    execute: async ({ canvas, content }) => {
      const target = resolveCanvasTarget(canvas);
      if (!target.ok) {
        throw new ToolInputError(target.error);
      }

      const operationKey = createOperationKey("slackCanvasWrite", {
        canvas_id: target.canvasId,
        content,
      });
      const cached = state.getOperationResult<{
        canvas_id: string;
        normalized_heading_count: number;
      }>(operationKey);
      if (cached) {
        return {
          ...cached,
          deduplicated: true,
        };
      }

      const written = await writeCanvasMarkdown(app, {
        canvasId: target.canvasId,
        markdown: content,
      });
      const response = {
        canvas_id: target.canvasId,
        normalized_heading_count: written.normalizedHeadingCount,
        summary: `Wrote canvas ${target.canvasId}`,
      };
      await state.setOperationResult(operationKey, response);
      return response;
    },
  });
}
