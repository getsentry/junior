import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import {
  openCodeChannelThread,
  type CodeChannelOrigin,
} from "@/chat/slack/code-channel/open";
import { ownsCodeChannel } from "@/chat/slack/code-channel/thread";
import { SHORT_TITLE_MAX_LENGTH } from "@/chat/services/short-title";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { MessageAgent } from "@/chat/agent/types";

export const openCodeChannelToolDefinition = zodToolDefinition({
  description:
    "Move work that takes many steps and that people will steer, such as a code change, to its own Slack code channel. Slack makes the channel from the message that started this Turn and posts its card in this Slack thread, so end this Turn without a reply. A new Thread starts in the channel with the task, and answers every message there. Returns the channel and the Thread ID for messageAgent.",
  exposure: "modelOnly",
  approvalMode: "auto",
  guardian: () => ({
    target: { ref: "new Slack code channel", audience: "internal" },
  }),
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: false,
  },
  inputSchema: z
    .object({
      title: z
        .string()
        .trim()
        .min(1)
        .max(SHORT_TITLE_MAX_LENGTH)
        .describe(
          "Short name of the work. Slack shows it as the channel name.",
        ),
      task: z
        .string()
        .trim()
        .min(1)
        .describe(
          "Self-contained brief: goal, targets, verified facts, constraints, allowed side effects, and done signal. It is the new Thread's only context.",
        ),
    })
    .strict(),
  outputSchema: juniorToolOutputSchema.extend({
    channel_id: z.string().min(1).describe("Slack channel ID of the channel."),
    thread_id: z
      .string()
      .min(1)
      .describe("Thread ID of the new Thread. Pass it to messageAgent."),
  }),
});

type OpenCodeChannelToolContext = {
  conversationId: string;
  messageAgent: MessageAgent;
  origin: CodeChannelOrigin;
  turnId: string;
};

export function createOpenCodeChannelTool(
  app: Pick<AppContext, "config" | "sql" | "stores">,
  context: OpenCodeChannelToolContext,
) {
  return zodTool({
    ...openCodeChannelToolDefinition,
    execute: async (input, options) => {
      const { origin } = context;
      const { toolCallId } = options;
      if (!toolCallId) {
        throw new ToolInputError(
          "openCodeChannel requires an active tool call ID. No change to the call can fix this.",
        );
      }
      if (
        await ownsCodeChannel(app, {
          channelId: origin.channelId,
          conversationId: context.conversationId,
          teamId: origin.teamId,
        })
      ) {
        throw new ToolInputError(
          "This Thread is already in its code channel. Do the work here.",
        );
      }
      const opened = await openCodeChannelThread(app, {
        idempotencyKey: `${context.turnId}:${toolCallId}`,
        origin,
        originThreadId: context.conversationId,
        title: input.title,
      });
      if (opened.status === "refused") {
        throw new ToolInputError(
          `Slack did not open a code channel (${opened.error}). Do the work in this Slack thread instead.`,
          { reason: "code_channel_refused" },
        );
      }
      await context.messageAgent(
        { to: opened.threadId, text: input.task },
        {
          ...(options.signal ? { signal: options.signal } : undefined),
          toolCallId,
        },
      );
      return { channel_id: opened.channelId, thread_id: opened.threadId };
    },
  });
}
