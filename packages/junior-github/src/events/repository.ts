import type { SubscribableResource } from "@sentry/junior-plugin-api";
import { gitHubRepoDataSchema } from "./scope.js";
import { GITHUB_DEPLOYMENT_EVENTS } from "./deployment.js";
import { GITHUB_ISSUE_EVENTS, GITHUB_ISSUE_SUGGESTED_EVENTS } from "./issue.js";
import {
  GITHUB_PULL_REQUEST_EVENTS,
  GITHUB_PULL_REQUEST_SUGGESTED_EVENTS,
} from "./pull-request.js";

export const GITHUB_REPOSITORY_IDENTIFIER = {
  format: "owner/repo",
  pattern: String.raw`^[^\s/:#]+\/[^\s/:#]+$`,
};

export function gitHubRepositoryResource(input: {
  repo: string;
}): Pick<SubscribableResource, "label" | "namespace" | "identifier"> {
  return {
    label: `GitHub repository ${input.repo}`,
    namespace: "github",
    identifier: input.repo.toLowerCase(),
  };
}

export const GITHUB_REPOSITORY_EVENTS = [
  ...GITHUB_DEPLOYMENT_EVENTS,
  ...GITHUB_ISSUE_EVENTS,
  ...GITHUB_PULL_REQUEST_EVENTS,
] as const;

export const GITHUB_REPOSITORY_SUGGESTED_EVENTS = [
  "issue.opened",
  "pull_request.opened",
  ...GITHUB_ISSUE_SUGGESTED_EVENTS.filter(
    (eventType) => eventType !== "issue.updated",
  ),
  ...GITHUB_PULL_REQUEST_SUGGESTED_EVENTS,
] as const;

export function gitHubRepositorySubscribable(input: {
  canSubscribe: boolean;
  repo: string;
}): SubscribableResource | undefined {
  if (!input.canSubscribe) return undefined;
  return {
    ...gitHubRepositoryResource(input),
    match: { repo: gitHubRepoDataSchema.parse(input.repo) },
    suggested_events: [...GITHUB_REPOSITORY_SUGGESTED_EVENTS],
    supported_events: [...GITHUB_REPOSITORY_EVENTS],
    type: "repository",
  };
}
