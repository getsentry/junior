import type { AppContext } from "@/app/context-types";
import { applyPluginFormatMarkdown } from "@/chat/plugins/hooks/prompt";
import { wrapBareSlackUserIds } from "@/chat/slack/mrkdwn";
import type { ConversationReportEvent } from "./schema/conversation";

function format(
  app: Pick<AppContext, "config" | "plugins">,
  text: string,
): string {
  return applyPluginFormatMarkdown(app, text, { platform: "web" });
}

/**
 * Apply plugin Markdown rewrites to transcript text for the dashboard, such
 * as Sentry short ID links. In a chat reply, a bare `@U123` is a Slack
 * user, as in Slack. Raw Event text shows as written.
 */
export function formatConversationEventText(
  app: Pick<AppContext, "config" | "plugins">,
  event: ConversationReportEvent,
): ConversationReportEvent {
  const { data } = event;
  if (data.type === "reply_posted") {
    return { ...event, data: { ...data, text: format(app, data.text) } };
  }
  if (data.type !== "message" || data.redacted) return event;
  if (data.eventNamespace) {
    return {
      ...event,
      data: {
        ...data,
        ...(data.trustedSummary
          ? { trustedSummary: format(app, data.trustedSummary) }
          : undefined),
        ...(data.events
          ? {
              events: data.events.map((item) =>
                item.trustedSummary
                  ? {
                      ...item,
                      trustedSummary: format(app, item.trustedSummary),
                    }
                  : item,
              ),
            }
          : undefined),
      },
    };
  }
  if (data.text === undefined || data.role === "system") return event;
  const text =
    data.role === "assistant" ? wrapBareSlackUserIds(data.text) : data.text;
  return { ...event, data: { ...data, text: format(app, text) } };
}
