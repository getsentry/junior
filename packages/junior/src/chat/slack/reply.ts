import type { AppContext } from "@/app/context-types";
import type { MessageCard } from "@/threads/cards";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { renderSlackCard, type SlackCard } from "./cards";
import type { ReplyAttribution, Source } from "@sentry/junior-plugin-api";
import type { Location } from "@/threads/location";
import {
  buildSlackReplyBlocks,
  buildSlackReplyFooter,
  formatReplyAttribution,
  // oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
} from "@/chat/slack/footer";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { escapeSlackMrkdwnText } from "@/chat/slack/mrkdwn";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { resolveHandleMentions } from "@/chat/events/people";
import { logWarn } from "@/chat/logging";
import { postSlackMessage } from "@/chat/slack/outbound";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { splitSlackReplyText, splitSlackText } from "@/chat/slack/output";
import { SLACK_MAX_TEXT_OBJECT_CHARS } from "./limits";
import { fitsSlackMetadataLimit } from "./work-object";

export interface SlackReplyTarget {
  channelId: string;
  threadTs?: string | undefined;
}

export function resolveSlackReplyTarget(args: {
  destination: SlackReplyTarget;
  location?: Location | undefined;
  source?: Source | undefined;
}): SlackReplyTarget {
  const { channelId } = args.destination;
  const sourceThreadTs =
    args.source?.kind === "slack" && args.source.channelId === channelId
      ? args.source.threadTs
      : undefined;
  const locationThreadTs =
    args.location?.provider === "slack" && args.location.channelId === channelId
      ? args.location.threadTs
      : undefined;
  const threadTs =
    sourceThreadTs ?? locationThreadTs ?? args.destination.threadTs;
  return { channelId, ...(threadTs ? { threadTs } : undefined) };
}

async function resolveReplyMentions(
  app: Pick<AppContext, "sql">,
  text: string,
  teamId: string,
): Promise<Map<string, string> | undefined> {
  try {
    return await resolveHandleMentions(app, text, teamId);
  } catch (error) {
    logWarn("slack.reply.mentions.failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

export async function sendSlackReply(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  args: {
    cards?: MessageCard[] | undefined;
    channelId: string;
    formatting?: {
      configuration?: Record<string, unknown> | undefined;
      teamId: string;
    };
    threadId: string;
    replyAttribution?: ReplyAttribution | undefined;
    text: string;
    threadTs?: string | undefined;
  },
): Promise<string[]> {
  const format = args.formatting && {
    configuration: args.formatting.configuration,
    mentions: await resolveReplyMentions(
      app,
      args.text,
      args.formatting.teamId,
    ),
  };
  const posts: Array<{ text: string; cards: SlackCard[] }> =
    splitSlackReplyText(app, args.text, format).map((text) => ({
      text,
      cards: [],
    }));
  const slackCards = (args.cards ?? []).flatMap((card): SlackCard[] => {
    const rendered = renderSlackCard(app, card, args.threadId);
    if (rendered.entity && fitsSlackMetadataLimit([rendered.entity])) {
      return [rendered];
    }
    return splitSlackText(rendered.text, SLACK_MAX_TEXT_OBJECT_CHARS).map(
      (text) => ({ entity: null, text }),
    );
  });
  const groups: SlackCard[][] = [];
  for (const slackCard of slackCards) {
    const group = groups.at(-1);
    const entities = [...(group ?? []), slackCard].flatMap((item) =>
      item.entity ? [item.entity] : [],
    );
    if (group && group.length < 5 && fitsSlackMetadataLimit(entities)) {
      group.push(slackCard);
    } else {
      groups.push([slackCard]);
    }
  }
  for (const [index, group] of groups.entries()) {
    const lastPost = posts.at(-1);
    if (index === 0 && lastPost) lastPost.cards = group;
    else posts.push({ text: "", cards: group });
  }
  const footer = buildSlackReplyFooter(app, {
    threadId: args.threadId,
    replyAttribution: args.replyAttribution,
  });
  const messageTs: string[] = [];
  let threadTs = args.threadTs;

  for (const [index, post] of posts.entries()) {
    const { text, cards } = post;
    const isFinalChunk = index === posts.length - 1;
    const blocks = buildSlackReplyBlocks(text, undefined) ?? [];
    for (const card of cards) {
      if (!card.entity) {
        blocks.push({
          type: "section",
          text: { type: "mrkdwn", text: card.text },
        });
      }
    }
    if (isFinalChunk || !text.trim()) {
      blocks.push(...(buildSlackReplyBlocks("", footer) ?? []));
    }
    const entities = cards.flatMap((card) =>
      card.entity ? [card.entity] : [],
    );
    const accessibleText = [text, ...cards.map((card) => card.text)]
      .filter(Boolean)
      .join("\n\n");
    const fallbackText =
      isFinalChunk && args.replyAttribution
        ? `${accessibleText}\n\n${escapeSlackMrkdwnText(formatReplyAttribution(args.replyAttribution))}`
        : accessibleText;
    // oxlint-disable-next-line no-await-in-loop -- Post reply chunks in order; the first one can set the thread root.
    const response = await postSlackMessage(app, {
      channelId: args.channelId,
      threadTs,
      text: fallbackText,
      ...(blocks.length ? { blocks } : undefined),
      ...(entities.length ? { entities } : undefined),
    });
    if (response.ts) {
      messageTs.push(response.ts);
      threadTs ??= response.ts;
    }
  }

  return messageTs;
}
