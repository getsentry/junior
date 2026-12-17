import {
  eventMatchFieldsSchema,
  type EventMatchFields,
} from "@sentry/junior-plugin-api";
import * as z from "zod";

export const gitHubRepoDataSchema = z.string().min(1).toLowerCase();

export const gitHubCommitShaDataSchema = z
  .string()
  .regex(/^[0-9a-f]{40}$/i)
  .toLowerCase();

export function gitHubRepoMatchFields(
  events: readonly string[],
): EventMatchFields {
  return eventMatchFieldsSchema.parse({
    repo: {
      kind: "string",
      case: "lower",
      description:
        "lowercase repository as owner/repo, such as getsentry/junior",
      events,
    },
  });
}

export function gitHubCommitMatchFields(
  events: readonly string[],
): EventMatchFields {
  return eventMatchFieldsSchema.parse({
    commitSha: {
      kind: "string",
      case: "lower",
      description: "full lowercase Git commit SHA",
      events,
    },
  });
}
