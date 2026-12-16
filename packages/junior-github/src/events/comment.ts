import {
  eventMatchFieldsSchema,
  type EventMatchFields,
} from "@sentry/junior-plugin-api";

export function gitHubSenderMatchFields(
  events: readonly string[],
): EventMatchFields {
  return eventMatchFieldsSchema.parse({
    senderId: {
      kind: "number",
      description:
        "immutable numeric GitHub user id of who wrote the comment or review, or made the update; prefer over logins",
      events,
    },
    senderLogin: {
      kind: "string",
      description:
        "GitHub login of who wrote the comment or review, or made the update; logins can be renamed",
      events,
    },
  });
}

export function gitHubCommentMatchFields(
  events: readonly string[],
): EventMatchFields {
  return eventMatchFieldsSchema.parse({
    mentionsBot: {
      kind: "boolean",
      description: "true when the comment or review mentions this GitHub App",
      events,
    },
    ...gitHubSenderMatchFields(events),
  });
}
