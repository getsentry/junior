import type { AppContext } from "@/app/context-types";
import type { KnownBlock, PlainTextElement } from "@slack/types";
import type { ReplyAttribution } from "@sentry/junior-plugin-api";
import { buildSentryConversationUrl } from "@/chat/sentry-links";
import { getPluginSlackConversationLink } from "@/chat/plugins/hooks/routes";
import { getDashboardConversationLink } from "@/chat/dashboard-link";
import { escapeSlackMrkdwnText, formatSlackLink } from "@/chat/slack/mrkdwn";

interface SlackReplyFooterItem {
  label: string;
  url?: string;
  value: string;
}

export interface SlackReplyFooter {
  attribution?: ReplyAttribution;
  items: SlackReplyFooterItem[];
}

/** Render compact reply attribution for the Slack footer. */
export function formatReplyAttribution(attribution: ReplyAttribution): string {
  return attribution.detail
    ? `${attribution.label} · ${attribution.detail}`
    : attribution.label;
}

/**
 * Build the compact conversation footer for visible Slack reply surfaces.
 *
 * Detailed turn metrics stay in the dashboard instead of Slack-visible copy.
 */
export function buildSlackReplyFooter(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  args: {
    conversationId?: string;
    replyAttribution?: ReplyAttribution | undefined;
  },
): SlackReplyFooter | undefined {
  const items: SlackReplyFooterItem[] = [];

  const conversationId = args.conversationId?.trim();
  if (conversationId) {
    const idItem: SlackReplyFooterItem = {
      label: "ID",
      value: conversationId,
    };
    const conversationUrl =
      getPluginSlackConversationLink(app, conversationId)?.url ??
      getDashboardConversationLink(app, conversationId) ??
      buildSentryConversationUrl(app, conversationId);
    if (conversationUrl) {
      idItem.url = conversationUrl;
    }
    items.push(idItem);
  }

  return items.length > 0 || args.replyAttribution
    ? {
        ...(args.replyAttribution
          ? { attribution: args.replyAttribution }
          : undefined),
        items,
      }
    : undefined;
}

/** Build Slack blocks for a reply chunk using the Slack-flavored markdown block for the body. */
export function buildSlackReplyBlocks(
  text: string,
  footer: SlackReplyFooter | undefined,
): KnownBlock[] | undefined {
  const blocks: KnownBlock[] = text.trim() ? [{ type: "markdown", text }] : [];

  if (footer && (footer.attribution || footer.items.length > 0)) {
    const attributionElements: PlainTextElement[] = footer.attribution
      ? [
          {
            type: "plain_text",
            text: formatReplyAttribution(footer.attribution),
          },
        ]
      : [];
    blocks.push({
      type: "context",
      elements: [
        ...attributionElements,
        ...footer.items.map((item) => ({
          type: "mrkdwn" as const,
          text: item.url
            ? `*${escapeSlackMrkdwnText(item.label)}:* ${formatSlackLink(item.url, item.value)}`
            : `*${escapeSlackMrkdwnText(item.label)}:* ${escapeSlackMrkdwnText(item.value)}`,
        })),
      ],
    });
  }

  return blocks.length ? blocks : undefined;
}
