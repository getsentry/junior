import type { EventInput } from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  GITHUB_ISSUE_UPDATE_CHANGES,
  gitHubIssueResource,
} from "../events/issue.js";
import { gitHubRepositoryResource } from "../events/repository.js";
import { gitHubRepoDataSchema } from "../events/scope.js";
import {
  definedValues,
  gitHubEventAuthor,
  gitHubEventKey,
  gitHubOpenedBy,
  gitHubOpenerSchema,
  gitHubSenderSchema,
  type GitHubAuthorOptions,
  nonBlank,
  providerTime,
  titleAndBodyText,
} from "./event-targets.js";

const issueUpdateWebhookSchema = z.object({
  action: z.enum(GITHUB_ISSUE_UPDATE_CHANGES),
  assignee: z.object({ login: z.string().nullish() }).nullish(),
  changes: z.record(z.string(), z.unknown()).optional(),
  issue: z.object({
    body: z.string().optional().nullable(),
    html_url: z.string().optional(),
    number: z.number(),
    title: z.string().optional(),
    updated_at: z.string().optional(),
    user: gitHubOpenerSchema.nullish(),
  }),
  label: z.object({ name: z.string() }).nullish(),
  milestone: z.object({ title: z.string() }).nullish(),
  repository: z.object({ full_name: z.string().min(1) }),
  sender: gitHubSenderSchema.optional(),
});
type IssueUpdateWebhook = z.output<typeof issueUpdateWebhookSchema>;

function describeIssueUpdate(delivery: IssueUpdateWebhook): {
  change: string;
  untrustedText?: string | undefined;
} {
  const assignee = nonBlank(delivery.assignee?.login);
  switch (delivery.action) {
    case "edited": {
      const fields = ["title", "body"].filter(
        (field) => field in (delivery.changes ?? {}),
      );
      return {
        change: fields.length ? `edited (${fields.join(", ")})` : "edited",
      };
    }
    case "labeled":
    case "unlabeled":
      return {
        change: delivery.action,
        untrustedText: delivery.label
          ? `Label: ${delivery.label.name}`
          : undefined,
      };
    case "assigned":
      return { change: assignee ? `assigned to ${assignee}` : "assigned" };
    case "unassigned":
      return {
        change: assignee ? `unassigned from ${assignee}` : "unassigned",
      };
    case "milestoned":
    case "demilestoned":
      return {
        change: delivery.action,
        untrustedText: delivery.milestone
          ? `Milestone: ${delivery.milestone.title}`
          : undefined,
      };
  }
}

export function normalizeIssueUpdateEvents(
  deliveryId: string,
  body: unknown,
  authors: GitHubAuthorOptions,
): EventInput[] | undefined {
  const parsed = issueUpdateWebhookSchema.safeParse(body);
  if (!parsed.success) return undefined;
  const update = describeIssueUpdate(parsed.data);
  const { action, label, sender } = parsed.data;
  const doneBy = sender?.login;
  const changedBy = gitHubEventAuthor({ login: doneBy, sender }, authors);
  if (changedBy.isSelf) return [];

  const input = {
    number: parsed.data.issue.number,
    repo: parsed.data.repository.full_name,
  };
  const issue = gitHubIssueResource(input);
  const untrustedText = [
    update.untrustedText,
    titleAndBodyText(parsed.data.issue),
  ]
    .filter((part): part is string => part !== undefined)
    .join("\n\n");
  return [issue, gitHubRepositoryResource(input)].map((resource) => ({
    eventKey: gitHubEventKey(deliveryId, "issue.updated"),
    eventType: "issue.updated",
    occurredAtMs: providerTime(parsed.data.issue.updated_at) ?? Date.now(),
    identifier: resource.identifier,
    trustedSummary: `${issue.label} was ${update.change}${doneBy ? ` by ${doneBy}` : ""}.`,
    ...(changedBy.author ? { author: changedBy.author } : undefined),
    ...gitHubOpenedBy(parsed.data.issue.user, authors),
    data: definedValues({
      repo: gitHubRepoDataSchema.parse(input.repo),
      issue: input.number,
      url: nonBlank(parsed.data.issue.html_url),
      change: action,
      label: label?.name.toLowerCase(),
      ...changedBy.data,
    }),
    ...(untrustedText ? { untrustedText } : undefined),
  }));
}
