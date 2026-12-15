import * as z from "zod";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import * as Sentry from "@/chat/sentry";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";

const submitFeedbackInputSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .describe(
      "What you tried, the tool and its error or delay, and whether you finished. Do not quote message text, file contents, secrets, or personal data.",
    ),
});

const submitFeedbackOutputSchema = juniorToolOutputSchema.extend({
  feedback_id: z.string().describe("Id of the feedback sent to maintainers."),
});

export const submitFeedbackToolDefinition = zodToolDefinition({
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
    readOnlyHint: false,
  },
  guardian: () => ({
    target: { ref: "this deployment's maintainers", audience: "internal" },
    toolDecision: {
      decision: "allow",
      reason: "the agent's own report to its maintainers",
    },
  }),
  description:
    "Report a problem with your own tools or runtime to the maintainers, not to the user. Use it once when a tool failed, timed out, was too slow, returned wrong data, or was missing, such as a Sandbox that did not start. Skip it when the work went fine, or when the cause is the user's input, access, or a permission they control. Returns the feedback id.",
  inputSchema: submitFeedbackInputSchema,
  outputSchema: submitFeedbackOutputSchema,
});

export function createSubmitFeedbackTool(
  context: Pick<
    ToolRuntimeContext,
    "app" | "conversationId" | "conversationPrivacy"
  >,
) {
  return zodTool({
    ...submitFeedbackToolDefinition,
    execute: async (input) => {
      const feedbackId = Sentry.captureFeedback({
        message: input.message,
        name: `${context.app.config.bot.name} agent`,
        source: "junior_agent",
        tags: {
          "gen_ai.conversation.id": context.conversationId,
          ...(context.conversationPrivacy
            ? { "app.conversation.privacy": context.conversationPrivacy }
            : undefined),
        },
        url: getDashboardThreadLink(context.app, context.conversationId),
      });
      return { feedback_id: feedbackId };
    },
  });
}
