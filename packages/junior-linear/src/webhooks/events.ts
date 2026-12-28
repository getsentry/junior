import type { EventInput } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { linearIssueResource, linearTeamResource } from "../events/issue.js";

const issueWebhookSchema = z
  .object({
    action: z.string(),
    createdAt: z.string().optional(),
    data: z
      .object({
        assignee: z
          .object({
            id: z.string().min(1).optional(),
            name: z.string().optional(),
          })
          .passthrough()
          .optional()
          .nullable(),
        description: z.string().optional().nullable(),
        id: z.string().min(1),
        identifier: z.string().trim().min(1),
        labels: z
          .array(z.object({ name: z.string().min(1) }).passthrough())
          .optional(),
        priorityLabel: z.string().optional(),
        project: z
          .object({ name: z.string().optional() })
          .passthrough()
          .optional()
          .nullable(),
        state: z
          .object({ name: z.string().optional() })
          .passthrough()
          .optional()
          .nullable(),
        team: z
          .object({ key: z.string().trim().min(1) })
          .passthrough()
          .optional(),
        teamKey: z.string().trim().min(1).optional(),
        title: z.string().optional(),
        url: z.url(),
      })
      .passthrough(),
    type: z.string(),
    updatedFrom: z
      .object({ assigneeId: z.string().nullish() })
      .passthrough()
      .nullish(),
    url: z.url().optional(),
    webhookTimestamp: z.number().finite().optional(),
  })
  .passthrough();

function issueText(
  issue: z.output<typeof issueWebhookSchema>["data"],
): string | undefined {
  const labels = issue.labels?.map((label) => label.name).join(", ");
  const parts = [
    issue.title ? `Title: ${issue.title}` : undefined,
    issue.description ? `Description: ${issue.description}` : undefined,
    issue.state?.name ? `State: ${issue.state.name}` : undefined,
    issue.priorityLabel ? `Priority: ${issue.priorityLabel}` : undefined,
    issue.project?.name ? `Project: ${issue.project.name}` : undefined,
    labels ? `Labels: ${labels}` : undefined,
    issue.assignee?.name ? `Assignee: ${issue.assignee.name}` : undefined,
    `URL: ${issue.url}`,
  ].filter((part): part is string => part !== undefined);
  return parts.length > 0 ? parts.join("\n") : undefined;
}

const issueEventDataSchema = z
  .object({
    assigneeId: z.string().min(1).toLowerCase().optional(),
    issueIdentifier: z.string().min(1).toUpperCase(),
    teamKey: z.string().min(1).toUpperCase(),
    url: z.url(),
  })
  .strict();

function occurredAtMs(input: {
  createdAt?: string | undefined;
  webhookTimestamp?: number | undefined;
}): number {
  const createdAt = input.createdAt ? Date.parse(input.createdAt) : Number.NaN;
  if (Number.isFinite(createdAt)) return createdAt;
  if (Number.isFinite(input.webhookTimestamp)) return input.webhookTimestamp!;
  return Date.now();
}

export function normalizeLinearEvents(input: {
  body: unknown;
  linearEvent: string;
}): EventInput[] {
  if (input.linearEvent.toLowerCase() !== "issue") return [];
  const parsed = issueWebhookSchema.safeParse(input.body);
  if (!parsed.success || parsed.data.type.toLowerCase() !== "issue") {
    return [];
  }

  const { action, data: issue, updatedFrom } = parsed.data;
  const teamKey = issue.team?.key ?? issue.teamKey;
  if (!teamKey) return [];
  const issueResource = linearIssueResource({ identifier: issue.identifier });
  const teamResource = linearTeamResource({ teamKey });
  const occurredAt = occurredAtMs(parsed.data);
  const data = {
    issueIdentifier: issue.identifier,
    teamKey,
    url: issue.url,
  };
  const untrustedText = issueText(issue);
  const events: Omit<EventInput, "identifier">[] = [];

  if (action === "create") {
    events.push({
      eventKey: `linear:${issue.id}:issue.created`,
      eventType: "issue.created",
      occurredAtMs: occurredAt,
      trustedSummary: `${issueResource.label} was created.`,
      data: issueEventDataSchema.parse(data),
      untrustedText,
    });
  }

  const assigneeId = issue.assignee?.id;
  const assigned =
    action === "create" ||
    (action === "update" && updatedFrom?.assigneeId !== undefined);
  if (assigned && assigneeId) {
    events.push({
      eventKey: `linear:${issue.id}:issue.assigned:${assigneeId}:${occurredAt}`,
      eventType: "issue.assigned",
      occurredAtMs: occurredAt,
      trustedSummary: `${issueResource.label} was assigned.`,
      data: issueEventDataSchema.parse({ ...data, assigneeId }),
      untrustedText,
    });
  }

  return events.flatMap((event) => [
    { ...event, identifier: issueResource.identifier },
    { ...event, identifier: teamResource.identifier },
  ]);
}
