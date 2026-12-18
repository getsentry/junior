import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import { archiveCodeChannel } from "@/chat/slack/code-channel/api";
import { readThreadCodeChannel } from "@/chat/slack/code-channel/thread";
import { unbindWholeChannel } from "@/threads/sql/bindings";
import { sendSlackReply } from "@/chat/slack/reply";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

export const closeCodeChannelToolDefinition = zodToolDefinition({
  description:
    "Post the final summary of the work in this Thread's Slack code channel, then archive the channel. Slack keeps the summary on the channel, and its history stays readable. Use it when the work is done or abandoned, or when people ask to wrap up. The summary is the reply, so end this Turn without a reply.",
  exposure: "modelOnly",
  approvalMode: "auto",
  guardian: () => ({
    target: { ref: "Slack code channel of this Thread", audience: "internal" },
  }),
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
    readOnlyHint: false,
  },
  inputSchema: z
    .object({
      summary: z
        .string()
        .trim()
        .min(1)
        .describe(
          "Markdown summary of the outcome: what changed, links to the pull requests, and what is left.",
        ),
    })
    .strict(),
  outputSchema: juniorToolOutputSchema.extend({
    channel_id: z.string().min(1).describe("Slack channel ID of the channel."),
  }),
});

export function createCloseCodeChannelTool(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  context: { threadId: string },
) {
  return zodTool({
    ...closeCodeChannelToolDefinition,
    execute: async (input) => {
      const channel = await readThreadCodeChannel(app, context.threadId);
      if (!channel) {
        throw new ToolInputError(
          "This Thread has no code channel. Reply with the summary instead.",
          { reason: "no_code_channel" },
        );
      }
      const [summaryTs] = await sendSlackReply(app, {
        channelId: channel.channelId,
        formatting: { teamId: channel.teamId },
        text: input.summary,
        threadId: context.threadId,
      });
      await archiveCodeChannel(app, channel.channelId, summaryTs);
      await unbindWholeChannel(app.sql, {
        provider: "slack",
        threadId: context.threadId,
      });
      return { channel_id: channel.channelId };
    },
  });
}
