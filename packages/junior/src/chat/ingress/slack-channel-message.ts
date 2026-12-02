import type { AppContext } from "@/app/context-types";
import { ingestEventAutomations } from "@/chat/event-automations/ingest";
import {
  SLACK_EVENT_NAMESPACE,
  slackChannelMessageEvent,
  type SlackChannelMessageAuthor,
} from "@/chat/slack/channel-message-events";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import type { SlackInboundEvent } from "./slack-payload";

/**
 * Run the channel-message automations of the channel for a new message or
 * thread reply.
 */
export async function ingestChannelMessage(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "queue"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    author: SlackChannelMessageAuthor;
    event: SlackInboundEvent;
    queue: ConversationWorkQueue;
    teamId?: string | undefined;
  },
): Promise<void> {
  // Use only `message`: Slack also sends `app_mention` for a mention in code.
  const { event } = args;
  if (event.type !== "message" || !event.channel || !event.ts || !args.teamId) {
    return;
  }
  const channelMessage = slackChannelMessageEvent({
    author: args.author,
    botId: event.bot_id,
    channelId: event.channel,
    subtype: event.subtype,
    text: event.text,
    threadTs: event.thread_ts,
    ts: event.ts,
  });
  if (!channelMessage) return;
  await ingestEventAutomations(
    app,
    { ...channelMessage, namespace: SLACK_EVENT_NAMESPACE },
    { queue: args.queue, teamId: args.teamId },
  );
}
