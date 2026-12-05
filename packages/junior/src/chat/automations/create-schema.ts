import * as z from "zod";
import { scheduleIntentSchema } from "@/chat/scheduled-automations/schedule-intent";
import { taskOutcomeInputSchema } from "@/chat/task-outcomes-schema";
import { automationTitleSchema, eventTriggerInputSchema } from "./edit-schema";
import { automationTaskSchema } from "./task";

// The dashboard bundle imports edit-schema.ts, so the create input, which
// only the server reads, lives here.
/**
 * A new Automation. It delivers to a public Slack channel that the request
 * names, because an API request has no Conversation to deliver to.
 * `idempotencyKey` stands in for the tool-call identity of the agent tool.
 */
export const automationCreateSchema = z
  .object({
    idempotencyKey: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe(
        "A unique key that you choose for this create, such as a UUID. Sending the same key again returns the automation that it created, so a retry never creates a second one. Use a new key after you delete that automation.",
      ),
    destination: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .refine((value) => value !== "current_conversation", {
        message: "Name a public Slack channel.",
      })
      .describe(
        "Public Slack channel that the automation delivers to: an id such as C123, a mention, or a channel name. The bot must already be a member of the channel. A private channel or DM can be a destination only when the automation is created from there.",
      ),
    title: automationTitleSchema
      .optional()
      .describe(
        "Short title, up to 60 characters. Omit to generate one from the task.",
      ),
    task: automationTaskSchema.describe(
      "Work for each run: an instruction, or a skill with optional context.",
    ),
    credentialMode: z
      .enum(["system", "creator"])
      .optional()
      .describe(
        "system, the default, uses the agent's own access. creator lets runs use your connected accounts.",
      ),
    outcomes: z
      .array(taskOutcomeInputSchema)
      .max(5)
      .optional()
      .describe(
        "Messages to send after a run. current_conversation posts to the destination, task_creator sends you a DM. Omit or send an empty list for runs that act without a message.",
      ),
    kind: z
      .enum(["scheduled", "event"])
      .describe(
        "scheduled runs on a schedule, event runs on each matching event.",
      ),
    schedule: scheduleIntentSchema
      .optional()
      .describe("When it runs. Required for a scheduled automation."),
    trigger: eventTriggerInputSchema
      .optional()
      .describe(
        "The events that start a run. Required for an event automation. Set resourceType and identifier for one resource, or leave out both for every resource.",
      ),
  })
  .strict()
  .superRefine((input, context) => {
    const [label, needed, other] =
      input.kind === "scheduled"
        ? (["A scheduled", "schedule", "trigger"] as const)
        : (["An event", "trigger", "schedule"] as const);
    if (input[needed] === undefined) {
      context.addIssue({
        code: "custom",
        message: `${label} automation needs ${needed}.`,
        path: [needed],
      });
    }
    if (input[other] !== undefined) {
      context.addIssue({
        code: "custom",
        message: `${label} automation takes ${needed}, not ${other}.`,
        path: [other],
      });
    }
  });

export type AutomationCreate = z.output<typeof automationCreateSchema>;
