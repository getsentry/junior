import {
  eventMatchFieldsSchema,
  type SubscribableResource,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { gitHubRepoDataSchema, gitHubRepoMatchFields } from "./scope.js";

export const GITHUB_RELEASE_EVENTS = ["release.published"] as const;

export const gitHubReleaseTagDataSchema = z
  .string()
  .trim()
  .min(1)
  .transform((tag) =>
    tag.replace(/[A-Z]+/g, (letters) => letters.toLowerCase()),
  );

export const GITHUB_RELEASE_MATCH_FIELDS = eventMatchFieldsSchema.parse({
  ...gitHubRepoMatchFields(GITHUB_RELEASE_EVENTS),
  tag: {
    kind: "string",
    description:
      "release tag with ASCII letters in lowercase, such as v1.2.0 or release/1.0",
    events: [...GITHUB_RELEASE_EVENTS],
  },
});

export const GITHUB_RELEASE_SUGGESTED_EVENTS = ["release.published"];

export const GITHUB_RELEASE_SOURCE_IDENTIFIER = {
  format: "release-source:owner/repo[:tag]",
  pattern: String.raw`^release-source:[^\s/:#]+\/[^\s/:#]+(?::[^\s:]+)?$`,
};

export function gitHubReleaseSourceResource(input: {
  repo: string;
  tag?: string | undefined;
}): Pick<SubscribableResource, "label" | "namespace" | "identifier"> {
  const repo = input.repo.toLowerCase();
  const tag = input.tag?.trim();
  return {
    label: `GitHub release for ${repo}`,
    namespace: "github",
    identifier: tag
      ? `release-source:${repo}:${encodeURIComponent(tag)}`
      : `release-source:${repo}`,
  };
}

export function gitHubReleaseSourceSubscribable(input: {
  canSubscribe: boolean;
  repo: string;
  tag?: string | undefined;
}): SubscribableResource | undefined {
  if (!input.canSubscribe) return undefined;
  const tag = input.tag?.trim();
  return {
    ...gitHubReleaseSourceResource(input),
    match: {
      repo: gitHubRepoDataSchema.parse(input.repo),
      ...(tag ? { tag: gitHubReleaseTagDataSchema.parse(tag) } : undefined),
    },
    suggested_events: GITHUB_RELEASE_SUGGESTED_EVENTS,
    supported_events: [...GITHUB_RELEASE_EVENTS],
    type: "release_source",
  };
}
