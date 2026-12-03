import type { AppContext } from "@/app/context-types";
import { automationCardStatus } from "@/chat/automations/card";
import { automationTaskText } from "@/chat/automations/task";
import type { SlackEvent } from "@slack/types";
import * as z from "zod";
import type { AutomationSummary } from "@/api/schema/automation";
import { readViewerAutomationSummary } from "@/chat/automations/read";
import {
  getDashboardConversationLink,
  getDashboardTaskLink,
} from "@/chat/dashboard-link";
import { readActorIdentity } from "@/chat/plugins/viewer";
import {
  slackEntitySchema,
  slackExternalRefIdSchema,
  type SlackEntity,
  type SlackTextField,
} from "./work-object";
import {
  eventTriggerExcludeText,
  eventTriggerFiltersText,
} from "@sentry/junior-plugin-api";
import { getSlackClient } from "./client";

type DetailField = NonNullable<
  SlackEntity["entity_payload"]["custom_fields"]
>[number];

function textField(key: string, label: string, value: string): SlackTextField {
  return { key, label, type: "string", value };
}

function dateField(
  key: string,
  label: string,
  value: string | undefined,
  empty: string,
): DetailField {
  return value
    ? {
        key,
        label,
        type: "slack#/types/timestamp",
        value: Math.floor(Date.parse(value) / 1000),
      }
    : textField(key, label, empty);
}

function renderAutomationDetails(
  app: Pick<AppContext, "config">,
  automation: AutomationSummary,
): SlackEntity | undefined {
  const url = getDashboardTaskLink(app, automation.id);
  if (!url) return undefined;

  const { status, warning } = automationCardStatus({
    status: automation.status,
    statusReason: automation.statusReason,
    triggerProblems:
      automation.kind === "event" ? automation.trigger.problems : undefined,
  });
  // Item entities use custom_fields only. Do not add task-specific fields.
  const fields: DetailField[] = [textField("status", "Status", status)];
  const { task } = automation;
  if (task.kind === "skill")
    fields.push(textField("skill", "Skill", task.skill));
  // A skill can run without context, and Slack rejects an empty field.
  const text = automationTaskText(task);
  if (text) {
    fields.push({
      ...textField(
        "description",
        task.kind === "skill" ? "Context" : "Instruction",
        text,
      ),
      format: "markdown",
      long: true,
    });
  }
  if (automation.kind === "scheduled") {
    fields.push(
      { ...textField("trigger", "Schedule", automation.schedule), long: true },
      dateField("next_run", "Next run", automation.nextRunAt, "None"),
    );
  } else {
    const { trigger } = automation;
    fields.push(
      textField("source", "Source", automation.source),
      { ...textField("resource", "Resource", automation.resource), long: true },
      {
        ...textField("events", "Events", trigger.events.join(", ")),
        long: true,
      },
      {
        ...textField(
          "filters",
          "Filters",
          trigger.filters.length > 0
            ? eventTriggerFiltersText(trigger.filters)
            : "No filters. Runs on every selected event.",
        ),
        long: true,
      },
      ...(trigger.exclude.length > 0
        ? [
            {
              ...textField(
                "exclude",
                "Skip when",
                eventTriggerExcludeText(trigger.exclude),
              ),
              long: true,
            },
          ]
        : []),
    );
  }
  if (warning) {
    fields.push({
      ...textField("warning", "Needs attention", warning),
      long: true,
    });
  }
  const lastRun = dateField(
    "last_run",
    "Last execution",
    automation.lastRunAt,
    "Never run",
  );
  if (automation.lastRunAt && automation.lastConversationId) {
    lastRun.link = getDashboardConversationLink(
      app,
      automation.lastConversationId,
    );
  }
  fields.push(
    textField(
      "outcomes",
      "Outcomes",
      automation.outcomes.length === 0
        ? "None (silent)"
        : `${automation.outcomes.length} message${automation.outcomes.length === 1 ? "" : "s"}`,
    ),
    textField(
      "destination",
      "Destination",
      `${automation.destination.label} · ${automation.destination.visibility}`,
    ),
    textField("created_by", "Created by", automation.createdBy),
    dateField("date_created", "Created", automation.createdAt, "Unknown"),
    textField(
      "executions",
      "Executions",
      `${automation.totalRuns} total · ${automation.runs[30]} in the last 30 days`,
    ),
    lastRun,
  );

  return {
    entity_type: "slack#/entities/item",
    external_ref: { id: automation.id, type: "automation" },
    url,
    entity_payload: {
      attributes: {
        title: { text: automation.title },
        display_type: "Automation",
      },
      custom_fields: fields,
    },
  };
}

const detailsEventSchema = z.object({
  trigger_id: z.string().min(1),
  user: z.string().min(1),
  external_ref: z.object({
    id: slackExternalRefIdSchema,
    type: z.literal("automation"),
  }),
}) satisfies z.ZodType<
  Pick<
    Extract<SlackEvent, { type: "entity_details_requested" }>,
    "trigger_id" | "user" | "external_ref"
  >
>;

/** Answer a Work Object open or refresh with current, viewer-visible facts. */
export async function presentSlackAutomationDetails(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  event: Record<string, unknown>,
  teamId: string | undefined,
): Promise<void> {
  const parsed = detailsEventSchema.safeParse(event);
  const client = getSlackClient(app);
  const triggerId = event["trigger_id"];
  if (typeof triggerId !== "string" || !triggerId) return;

  if (!parsed.success || !teamId) {
    await client.entity.presentDetails({
      trigger_id: triggerId,
      error: { status: "not_found" },
    });
    return;
  }

  const identity = await readActorIdentity(app, {
    platform: "slack",
    teamId,
    userId: parsed.data.user,
  });
  const automation = identity?.user
    ? await readViewerAutomationSummary(
        app,
        identity.user,
        parsed.data.external_ref.id,
      )
    : undefined;
  const entity = automation
    ? renderAutomationDetails(app, automation)
    : undefined;
  if (!entity) {
    // Use one response for inaccessible and deleted objects. Do not leak titles.
    await client.entity.presentDetails({
      trigger_id: triggerId,
      error: { status: "not_found" },
    });
    return;
  }

  await client.entity.presentDetails({
    trigger_id: triggerId,
    metadata: slackEntitySchema.parse(entity),
  });
}
