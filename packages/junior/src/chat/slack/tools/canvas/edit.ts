import { slackFileTarget } from "@/chat/slack/channel-audience";
import {
  readCanvas,
  writeCanvasMarkdown,
} from "@/chat/slack/tool-support/canvas/api";
import {
  resolveCanvasTarget,
  slackCanvasRefParam,
} from "@/chat/slack/tool-support/canvas/context";
import { normalizeCanvasMarkdown } from "@/chat/slack/tool-support/canvas/markdown";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { createOperationKey } from "@/chat/tool-support/idempotency";
import { normalizeToLf } from "@/chat/tool-support/line-endings";
import {
  buildCompactDiff,
  prepareTextReplacementArguments,
  validateAndApplyTextEdits,
  type TextReplacement,
} from "@/chat/tool-support/text-edits";
import type { ToolState } from "@/chat/tool-runtime/types";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { SLACK_TOOL_SOURCE } from "@/chat/slack/tool-support/tool-source";
import type { AppContext } from "@/app/context-types";

function prepareCanvasEditArguments(input: unknown): {
  canvas: string;
  edits: TextReplacement[];
} {
  return prepareTextReplacementArguments(input);
}

const editReplacementSchema = z.object({
  old_text: z
    .string()
    .min(1)
    .describe(
      "Exact Canvas markdown to replace. It must be unique in the current Canvas body and must not overlap another edit.",
    ),
  new_text: z.string().describe("Replacement Canvas markdown for this edit."),
});

const slackCanvasEditOutputSchema = juniorToolOutputSchema
  .extend({
    canvas_id: z.string().optional(),
    title: z.string().optional(),
    url: z.string().optional(),
    diff: z.string().optional(),
    first_changed_line: z.number().int().positive().optional(),
    replacements: z.number().int().nonnegative().optional(),
    normalized_heading_count: z.number().int().nonnegative().optional(),
    summary: z.string().optional(),
    deduplicated: z.boolean().optional(),
  })
  .strict();

export const slackCanvasEditToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: SLACK_TOOL_SOURCE,
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: false,
  },
  approvalMode: "review",
  description:
    "Edit a Slack canvas with exact markdown replacements. Returns a diff.",
  prepareArguments: prepareCanvasEditArguments,
  inputSchema: z.object({
    canvas: slackCanvasRefParam,
    edits: z
      .array(editReplacementSchema)
      .min(1)
      .describe(
        "Exact replacements matched against the current Canvas body, not incrementally.",
      ),
  }),
  outputSchema: slackCanvasEditOutputSchema,
});

export function createSlackCanvasEditTool(
  app: Pick<AppContext, "config">,
  state: ToolState,
) {
  return zodTool({
    ...slackCanvasEditToolDefinition,
    guardian: async ({ canvas }) => {
      const target = resolveCanvasTarget(canvas);
      return target.ok
        ? { target: await slackFileTarget(app, "canvas", target.canvasId) }
        : undefined;
    },
    execute: async ({ canvas, edits }) => {
      const target = resolveCanvasTarget(canvas);
      if (!target.ok) {
        throw new ToolInputError(target.error);
      }

      const operationKey = createOperationKey("slackCanvasEdit", {
        canvas_id: target.canvasId,
        edits,
      });
      const cached = state.getOperationResult<{
        canvas_id: string;
        diff: string;
        first_changed_line?: number;
        replacements: number;
      }>(operationKey);
      if (cached) {
        return {
          ...cached,
          deduplicated: true,
        };
      }

      const current = await readCanvas(app, target.canvasId);
      const normalizedContent = normalizeToLf(current.content);
      const { baseContent, newContent } = validateAndApplyTextEdits(
        normalizedContent,
        edits,
        target.canvasId,
      );
      const written = await writeCanvasMarkdown(app, {
        canvasId: target.canvasId,
        markdown: newContent,
      });
      const diff = buildCompactDiff(
        normalizeCanvasMarkdown(baseContent).markdown,
        written.markdown,
      );
      const response = {
        canvas_id: target.canvasId,
        title: current.title,
        url: current.permalink,
        diff: diff.diff,
        first_changed_line: diff.firstChangedLine,
        replacements: edits.length,
        normalized_heading_count: written.normalizedHeadingCount,
        summary: `Edited canvas ${target.canvasId}`,
      };
      await state.setOperationResult(operationKey, response);
      return response;
    },
  });
}
