import {
  eventDataSchema,
  type EventData,
  type EventInput,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  SENTRY_ISSUE_LEVELS,
  SENTRY_ISSUE_PRIORITIES,
  sentryIssueResource,
  sentryProjectResource,
} from "../events/issue.js";
import {
  SENTRY_METRIC_ALERT_ACTIONS,
  sentryMetricAlertResource,
} from "../events/metric-alert.js";
import { sentrySlugDataSchema } from "../events/scope.js";

const METRIC_ISSUE_TYPE_ID = 8001;
const DETECTOR_ALERT_RULE_ID_OFFSET = 10_000_000_000;

function metricIssueAction(
  priority: number | null | undefined,
): "critical" | "warning" | undefined {
  if (priority === 75) return "critical";
  if (priority === 50) return "warning";
  return undefined;
}

const issueLevelSchema = z
  .enum(SENTRY_ISSUE_LEVELS)
  .optional()
  .catch(undefined);
const issuePrioritySchema = z
  .enum(SENTRY_ISSUE_PRIORITIES)
  .optional()
  .catch(undefined);

const issueWebhookSchema = z
  .object({
    action: z.literal("created"),
    data: z.object({
      issue: z
        .object({
          culprit: z.string().optional(),
          firstSeen: z.string().optional(),
          id: z.string().min(1),
          issueCategory: z.string().optional(),
          issueType: z.string().optional(),
          level: issueLevelSchema,
          priority: issuePrioritySchema,
          project: z.object({ slug: z.string().min(1) }).passthrough(),
          title: z.string().optional(),
          url: z.string().url(),
          web_url: z.string().url().optional(),
        })
        .passthrough(),
    }),
    installation: z.object({ uuid: z.string().min(1) }).passthrough(),
  })
  .passthrough();

const metricAlertWebhookSchema = z
  .object({
    action: z.enum(SENTRY_METRIC_ALERT_ACTIONS),
    data: z.object({
      description_text: z.string().optional(),
      description_title: z.string().optional(),
      metric_alert: z
        .object({
          alert_rule: z
            .object({
              id: z.coerce.string().min(1),
              projects: z.array(z.string().min(1)).optional(),
            })
            .passthrough(),
          id: z.coerce.string().min(1),
        })
        .passthrough(),
      web_url: z.string().url(),
    }),
    installation: z.object({ uuid: z.string().min(1) }).passthrough(),
  })
  .passthrough();

const eventAlertWebhookSchema = z
  .object({
    action: z.literal("triggered"),
    data: z.object({
      event: z
        .object({
          issue_url: z.string().url(),
          occurrence: z
            .object({
              evidenceData: z
                .object({
                  alertId: z.coerce.string().min(1).nullish(),
                  detectorId: z.coerce.number().int().positive(),
                })
                .passthrough(),
              id: z.string().min(1),
              issueTitle: z.string().optional(),
              priority: z.number().int().nullish(),
              subtitle: z.string().optional(),
              type: z.literal(METRIC_ISSUE_TYPE_ID),
            })
            .passthrough(),
          url: z.string().url(),
          web_url: z.string().url(),
        })
        .passthrough(),
    }),
    installation: z.object({ uuid: z.string().min(1) }).passthrough(),
  })
  .passthrough();

function organizationSlug(url: string): string | undefined {
  const parsed = z.url().safeParse(url);
  if (!parsed.success) return undefined;
  const { hostname, pathname } = new URL(parsed.data);
  const segments = pathname.split("/").filter(Boolean);
  const index = segments.indexOf("organizations");
  const slug =
    index >= 0
      ? segments[index + 1]
      : hostname.split(".").length >= 3
        ? hostname.split(".")[0]
        : undefined;
  return slug?.toLowerCase() || undefined;
}

function providerTime(value: string | undefined): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) ? seconds * 1000 : undefined;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function issueText(issue: {
  culprit?: string | undefined;
  title?: string | undefined;
}): string | undefined {
  const parts = [
    issue.title ? `Title: ${issue.title}` : undefined,
    issue.culprit ? `Culprit: ${issue.culprit}` : undefined,
  ].filter((part): part is string => part !== undefined);
  return parts.length > 0 ? parts.join("\n") : undefined;
}

const issueEventDataSchema = z
  .object({
    projects: z.array(sentrySlugDataSchema).length(1),
    issueId: z.string().min(1),
    level: z.enum(SENTRY_ISSUE_LEVELS).optional(),
    priority: z.enum(SENTRY_ISSUE_PRIORITIES).optional(),
    issueCategory: z.string().min(1).optional(),
    issueType: z.string().min(1).optional(),
    url: z.string().url().optional(),
  })
  .strict();

function issueData(
  issue: z.output<typeof issueWebhookSchema>["data"]["issue"],
): EventData {
  return issueEventDataSchema.parse(
    definedValues({
      projects: [issue.project.slug],
      issueId: issue.id,
      level: issue.level,
      priority: issue.priority,
      issueCategory: issue.issueCategory || undefined,
      issueType: issue.issueType || undefined,
      url: issue.web_url,
    }),
  );
}

const metricAlertEventDataSchema = z
  .object({
    projects: z.array(sentrySlugDataSchema).min(1).optional(),
    alertRuleId: z.string().min(1),
    incidentId: z.string().min(1).optional(),
    url: z.string().url(),
  })
  .strict();

function definedValues(data: Record<string, unknown>): EventData {
  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined),
  );
}

function metricAlertData(
  input: Omit<z.input<typeof metricAlertEventDataSchema>, "projects">,
  projects: string[],
): EventData {
  const data = metricAlertEventDataSchema.parse(
    definedValues({
      ...input,
      projects: projects.length > 0 ? projects : undefined,
    }),
  );
  if (eventDataSchema.safeParse(data).success) return data;
  const { projects: _projects, ...rest } = data;
  return rest;
}

interface WebhookInput {
  body: unknown;
  hookResource: string;
  hookTimestamp?: string | undefined;
}

function normalizeIssueEvents(input: WebhookInput): EventInput[] {
  const parsed = issueWebhookSchema.safeParse(input.body);
  if (!parsed.success) return [];

  const issue = parsed.data.data.issue;
  const org = organizationSlug(issue.url);
  if (!org) return [];
  const issueResource = sentryIssueResource({
    issueId: issue.id,
    org,
    project: issue.project.slug,
  });
  const projectResource = sentryProjectResource({
    org,
    project: issue.project.slug,
  });
  const eventType = "issue.created";
  const occurredAtMs =
    providerTime(issue.firstSeen) ??
    providerTime(input.hookTimestamp) ??
    Date.now();
  const untrustedText = issueText(issue);
  const event = {
    eventKey: `sentry:${issueResource.identifier}:${eventType}`,
    eventType,
    objectType: "task",
    occurredAtMs,
    trustedSummary: `${issueResource.label} was created.`,
    data: issueData(issue),
    ...(untrustedText ? { untrustedText } : undefined),
  } satisfies Omit<EventInput, "identifier">;

  return [
    { ...event, identifier: issueResource.identifier },
    { ...event, identifier: projectResource.identifier },
  ];
}

function normalizeMetricAlertEvents(input: WebhookInput): EventInput[] {
  const parsed = metricAlertWebhookSchema.safeParse(input.body);
  if (!parsed.success) return [];
  const eventType = `metric_alert.${parsed.data.action}` as const;

  const { data } = parsed.data;
  const org = organizationSlug(data.web_url);
  if (!org) return [];
  const alertRuleId = data.metric_alert.alert_rule.id;
  const incidentId = data.metric_alert.id;
  const resource = sentryMetricAlertResource({ alertRuleId, org });
  const untrustedText = [data.description_title, data.description_text]
    .filter((part): part is string => Boolean(part))
    .join("\n");

  const projects = [
    ...new Set(
      (data.metric_alert.alert_rule.projects ?? []).map((project) =>
        project.toLowerCase(),
      ),
    ),
  ];
  const event = {
    eventKey: `sentry:${resource.identifier}:${incidentId}:${eventType}`,
    eventType,
    objectType: "item",
    occurredAtMs: providerTime(input.hookTimestamp) ?? Date.now(),
    trustedSummary: `${resource.label} is ${parsed.data.action}.`,
    data: metricAlertData(
      { alertRuleId, incidentId, url: data.web_url },
      projects,
    ),
    ...(untrustedText ? { untrustedText } : undefined),
  } satisfies Omit<EventInput, "identifier">;

  return [
    { ...event, identifier: resource.identifier },
    ...projects.map((project) => ({
      ...event,
      identifier: sentryProjectResource({ org, project }).identifier,
    })),
  ];
}

function projectSlug(eventUrl: string): string | undefined {
  const segments = new URL(eventUrl).pathname.split("/").filter(Boolean);
  const index = segments.indexOf("projects");
  return index >= 0
    ? segments[index + 2]?.toLowerCase() || undefined
    : undefined;
}

function normalizeEventAlertEvents(input: WebhookInput): EventInput[] {
  const parsed = eventAlertWebhookSchema.safeParse(input.body);
  if (!parsed.success) return [];

  const { event } = parsed.data.data;
  const { occurrence } = event;
  const action = metricIssueAction(occurrence.priority);
  const org = organizationSlug(event.issue_url);
  const project = projectSlug(event.url);
  if (!action || !org || !project) return [];

  const eventType = `metric_alert.${action}` as const;
  const alertRuleId =
    occurrence.evidenceData.alertId ??
    String(occurrence.evidenceData.detectorId + DETECTOR_ALERT_RULE_ID_OFFSET);
  const resource = sentryMetricAlertResource({ alertRuleId, org });
  const untrustedText = [occurrence.issueTitle, occurrence.subtitle]
    .filter((part): part is string => Boolean(part))
    .join("\n");
  const base = {
    eventKey: `sentry:${resource.identifier}:occurrence:${occurrence.id}:${eventType}`,
    eventType,
    objectType: "item",
    occurredAtMs: providerTime(input.hookTimestamp) ?? Date.now(),
    trustedSummary: `${resource.label} is ${action}.`,
    data: metricAlertData({ alertRuleId, url: event.web_url }, [project]),
    ...(untrustedText ? { untrustedText } : undefined),
  } satisfies Omit<EventInput, "identifier">;

  return [
    { ...base, identifier: resource.identifier },
    { ...base, identifier: sentryProjectResource({ org, project }).identifier },
  ];
}

export function normalizeSentryEvents(input: WebhookInput): EventInput[] {
  switch (input.hookResource) {
    case "issue":
      return normalizeIssueEvents(input);
    case "metric_alert":
      return normalizeMetricAlertEvents(input);
    case "event_alert":
      return normalizeEventAlertEvents(input);
    default:
      return [];
  }
}
