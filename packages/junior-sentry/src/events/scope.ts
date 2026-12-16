import {
  eventMatchFieldsSchema,
  type EventMatchFields,
} from "@sentry/junior-plugin-api";
import * as z from "zod";

export const sentrySlugDataSchema = z.string().min(1).toLowerCase();

export function sentryProjectsMatchFields(
  events: readonly string[],
): EventMatchFields {
  return eventMatchFieldsSchema.parse({
    projects: {
      kind: "string",
      case: "lower",
      list: true,
      description:
        "lowercase Sentry project slugs, such as junior; an issue has one, a metric alert has the projects of its rule",
      events,
    },
  });
}
