import type { SlackAdapter } from "@chat-adapter/slack";
import { Message } from "chat";
import type { InboxItemChangeRecord } from "@/threads/inbox-item-change";
import type { SlackMessageTs } from "@/chat/slack/timestamp";
import type { SlackInteractivePayload } from "./slack-payload";

export interface SlackInteractionInputFacts {
  reviewItemChange?: InboxItemChangeRecord | undefined;
}

export function buildSlackInteractionInput(args: {
  adapter: SlackAdapter;
  channelId: string;
  inputTs: SlackMessageTs;
  messageId: string;
  messageTs: SlackMessageTs;
  payload: SlackInteractivePayload;
  text: string;
  threadTs: SlackMessageTs;
  userId: string;
}): Message {
  const event = {
    type: "message",
    channel: args.channelId,
    team: args.payload.team?.id,
    text: args.text,
    thread_ts: args.threadTs,
    ts: args.inputTs,
    user: args.userId,
    user_team: args.payload.user?.team_id,
  };
  const parsed = args.adapter.parseMessage(event);
  return new Message({
    attachments: parsed.attachments,
    author: parsed.author,
    formatted: parsed.formatted,
    id: args.messageId,
    isMention: true,
    links: parsed.links,
    metadata: parsed.metadata,
    raw: { ...event, ts: args.messageTs },
    text: parsed.text,
    threadId: parsed.threadId,
  });
}
