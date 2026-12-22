import type { AppContext } from "@/app/context-types";
import { ingestEventAutomations } from "@/automations/events/ingest";
import { SYSTEM_AUTHOR } from "@/chat/identities/trust";
import {
  SLACK_EVENT_NAMESPACE,
  slackChannelMessageEvent,
  type SlackChannelMessageAuthor,
} from "@/chat/slack/channel-message-events";
import type { SlackInboundEvent } from "./slack-payload";

export async function ingestChannelMessage(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "engine"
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
    admit?: () => Promise<boolean>;
    author: SlackChannelMessageAuthor;
    event: SlackInboundEvent;
    teamId?: string | undefined;
  },
): Promise<void> {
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
    {
      ...(args.admit ? { admit: args.admit } : undefined),
      author: SYSTEM_AUTHOR,
      teamId: args.teamId,
    },
  );
}
