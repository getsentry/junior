import {
  eventMatchFieldsSchema,
  type SubscribableResource,
} from "@sentry/junior-plugin-api";

export const LINEAR_ISSUE_EVENTS = ["issue.created", "issue.assigned"] as const;

export const LINEAR_ISSUE_MATCH_FIELDS = eventMatchFieldsSchema.parse({
  issueIdentifier: {
    kind: "string",
    case: "upper",
    description: "uppercase Linear issue identifier, such as SRE-123",
    events: [...LINEAR_ISSUE_EVENTS],
  },
  teamKey: {
    kind: "string",
    case: "upper",
    description: "uppercase Linear team key for the issue, such as SRE",
    events: [...LINEAR_ISSUE_EVENTS],
  },
  assigneeId: {
    kind: "string",
    case: "lower",
    description:
      "Linear user ID (UUID) of the new assignee, not a name; look it up with a Linear user tool",
    events: ["issue.assigned"],
  },
});

export function linearIssueResource(input: {
  identifier: string;
}): Pick<SubscribableResource, "identifier" | "label" | "namespace"> {
  const identifier = input.identifier.toUpperCase();
  return {
    identifier,
    label: `Linear issue ${identifier}`,
    namespace: "linear",
  };
}

export function linearTeamResource(input: {
  teamKey: string;
}): Pick<SubscribableResource, "identifier" | "label" | "namespace"> {
  const teamKey = input.teamKey.toUpperCase();
  return {
    identifier: teamKey,
    label: `Linear team ${teamKey}`,
    namespace: "linear",
  };
}
