import type { AppContext } from "@/app/context-types";
import type { Event } from "@sentry/junior-plugin-api";
import { isFeedbackEvent } from "@/chat/events/catalog";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { resolveEventAuthor, type AuthorTrust } from "@/chat/identities/trust";
import { logInfo } from "@/chat/logging";

export async function resolveAdmittedAuthor(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackBotTeamIds" | "sql" | "state"
  >,
  event: Event,
): Promise<AuthorTrust | undefined> {
  const author = await resolveEventAuthor(app, event, event.author);
  const feedback = isFeedbackEvent(buildEventCatalog(app), event);
  if (author.status === "untrusted") {
    logInfo("event.author.untrusted", {
      "app.event.event_type": event.eventType,
      "app.event.namespace": event.namespace,
      "app.event.author.reason": author.reason,
    });
    if (feedback && author.reason === "check_failed") {
      throw new Error("The author check of a feedback Event failed");
    }
  }
  return feedback && author.status !== "trusted" ? undefined : author;
}
