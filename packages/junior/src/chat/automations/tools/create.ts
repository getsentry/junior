import type { AppContext } from "@/app/context-types";
import { declaredEventKeys } from "@sentry/junior-plugin-api";
import {
  taskOutcomeInputSchema,
  type TaskOutcomeInput,
} from "@/chat/task-outcomes-schema";
import * as z from "zod";
import {
  automationContextToolSchema,
  automationInstructionToolSchema,
} from "@/chat/automations/edit-schema";
import { requireAutomationSkill } from "@/chat/automations/edit-rules";
import { createAutomation } from "@/chat/automations/create";
import type { SkillMetadata } from "@/chat/skills";
import {
  requireToolCaller,
  requireToolCreator,
  type AutomationToolContext,
} from "@/chat/automations/tool-access";
import {
  automationDestinationParam,
  resolveToolDestination,
  automationDeliveryTarget,
} from "@/chat/automations/tool-destination";
import {
  automationSkillToolSchema,
  automationToolResult,
  automationToolResultSchema,
  automationTriggerSchema,
  newAutomationTask,
  triggerKind,
} from "@/chat/automations/tool-support";
import { requireEventAutomationTrigger } from "@/chat/event-automations/tool-support";
import type { EventCatalog } from "@/chat/events/catalog";
import { scheduleIntentFromTool } from "@/chat/scheduled-automations/schedule-intent";
import { slackChannelMessageTrigger } from "@/chat/slack/channel-message-events";
import { SHORT_TITLE_MAX_LENGTH } from "@/chat/services/short-title";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { AUTOMATIONS_TOOL_SOURCE } from "@/chat/automations/tool-source";

// An outcome's `current_conversation` is the Automation's destination. When
// the Automation delivers somewhere other than this Conversation, say so in
// code, so action review reads the real target of its messages.
function describeDelivery(input: {
  destination?: string | null;
  outcomes?: TaskOutcomeInput[];
}): string {
  const postsToDestination = input.outcomes?.some(
    (outcome) => outcome.destination === "current_conversation",
  );
  const elsewhere =
    input.destination && input.destination !== "current_conversation";
  if (!elsewhere || !postsToDestination) return "";
  return `Its send_message outcomes with destination current_conversation post to ${input.destination}, the automation's destination, not to this conversation.`;
}

/**
 * Create the tool that stores a scheduled or event Automation.
 *
 * @runBuilt createAutomation
 */
export function createAutomationTool(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  context: AutomationToolContext,
  catalog: EventCatalog,
  /** Every discovered skill, listed in the skill input. */
  skills: readonly SkillMetadata[] = [],
) {
  const trigger = automationTriggerSchema(catalog);
  return zodTool({
    exposure: "deferred",
    source: AUTOMATIONS_TOOL_SOURCE,
    approvalMode: "review",
    describeProposal: describeDelivery,
    guardian: async (input) => ({
      target: await automationDeliveryTarget(
        app,
        context,
        input.destination ?? "current_conversation",
      ),
    }),
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: false,
    },
    executionMode: "sequential",
    description:
      "Create a durable automation. It delivers to a Slack channel or DM, never a thread or a web conversation. A skill that automations run leaves schedules, destinations, and run endings to the automation. Ordinary watch, notify, or tell-me-when requests use watchEvents instead. Store the requested future work; do not perform it or check its service access now unless the user also asks for that. When the trigger is known, create it without redundant confirmation.",
    inputSchema: z
      .object({
        instruction: automationInstructionToolSchema.nullable().optional(),
        skill: automationSkillToolSchema(skills).nullable().optional(),
        context: automationContextToolSchema.nullable().optional(),
        title: z
          .string()
          .trim()
          .min(1)
          .max(SHORT_TITLE_MAX_LENGTH)
          .nullable()
          .describe(
            "Optional short display title. Omit or use null to generate one from the instruction or skill.",
          )
          .optional(),
        trigger: trigger.describe(
          'Use type "schedule" for one-time or recurring work. Use type "event" only when the user explicitly asks for an event automation or durable whenever-this-happens-do-X work; it runs for every matching event.',
        ),
        outcomes: z
          .array(taskOutcomeInputSchema)
          .max(5)
          .describe(
            "Successful work is silent by default: omit this or use an empty list when the Automation acts through tools without a status message. Add send_message only when the user asks for a reminder, notification, post, digest, summary, or other visible result.",
          )
          .optional(),
        credential_mode: z
          .enum(["creator", "system"])
          .nullable()
          .describe(
            "Omit or use null for the system default: runs use your own credentials. Use creator only when the creator asks for their connected credentials to be available to the runs. Each run loads its own tools, so do not check access or ask for a connection first.",
          )
          .optional(),
        destination: automationDestinationParam
          .nullable()
          .describe(
            // A web Conversation has no Slack channel or DM to default to.
            `${automationDestinationParam.description} ${
              context.destination
                ? "Omit or use null for current_conversation."
                : "Required: current_conversation is unavailable here."
            }`,
          )
          .optional(),
      })
      .strict(),
    prepareArguments(args) {
      const input = args as {
        instruction?: string | null;
        skill?: string | null;
        context?: string | null;
        title?: string | null;
        trigger: z.input<typeof trigger>;
        outcomes?: TaskOutcomeInput[];
        credential_mode?: "creator" | "system" | null;
        destination?: string | null;
      };
      const prepared = { ...input };
      if (prepared.title == null) {
        delete prepared.title;
      }
      if (prepared.instruction == null) {
        delete prepared.instruction;
      }
      if (prepared.skill == null) {
        delete prepared.skill;
      }
      if (prepared.context == null) {
        delete prepared.context;
      }
      if (prepared.credential_mode === null) {
        delete prepared.credential_mode;
      }
      if (prepared.destination == null) {
        delete prepared.destination;
      }
      return prepared;
    },
    outputSchema: automationToolResultSchema,
    async execute(input, options) {
      const kind = triggerKind(input.trigger);
      const caller = await requireToolCaller(context);
      const { destination, visibility } = await resolveToolDestination(
        app,
        context,
        caller,
        input.destination ?? "current_conversation",
      );
      const creator = requireToolCreator(caller, destination, kind);
      const { createdBy } = creator;
      // prepareArguments removed the nulls.
      const task = newAutomationTask(
        {
          instruction: input.instruction ?? undefined,
          skill: input.skill ?? undefined,
          context: input.context ?? undefined,
        },
        { creator: createdBy },
      );
      await requireAutomationSkill(app, task, undefined);
      const eventTrigger =
        input.trigger.type === "event"
          ? requireEventAutomationTrigger(
              catalog,
              slackChannelMessageTrigger(
                {
                  ...input.trigger,
                  match: input.trigger.match
                    ? declaredEventKeys(input.trigger.match)
                    : undefined,
                  exclude: input.trigger.exclude
                    ? declaredEventKeys(input.trigger.exclude)
                    : undefined,
                },
                destination.channelId,
              ),
            )
          : undefined;
      const toolCallId = options.toolCallId?.trim();
      if (!toolCallId) {
        throw new Error("Automation creation requires a tool-call identity.");
      }
      const created = await createAutomation(app, {
        creator,
        destination,
        visibility,
        // Replaying a durable tool call returns its original Automation.
        operationKey: toolCallId,
        task,
        trigger:
          input.trigger.type === "schedule"
            ? {
                type: "schedule",
                schedule: scheduleIntentFromTool(input.trigger.schedule),
              }
            : { type: "event", trigger: eventTrigger! },
        credentialMode: input.credential_mode ?? "system",
        outcomes: input.outcomes,
        title: input.title ?? undefined,
        titleCost: { conversationId: context.conversationId },
        titleModelId: context.titleModelId,
        userId: caller.resolved?.user?.id,
        originalRequest: context.userText,
        nowMs: context.now?.() ?? Date.now(),
        signal: options.signal,
      });
      return automationToolResult(
        app,
        context.conversationId,
        created,
        catalog,
        "created",
      );
    },
  });
}
