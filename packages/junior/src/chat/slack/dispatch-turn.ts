import { Message } from "chat";
import type { DispatchRecord } from "@/chat/agent-dispatch/types";
import { getDispatchInputMessageId } from "@/chat/agent-dispatch/store";

export function dispatchInputMessage(
  dispatch: DispatchRecord,
  slackThreadId: string,
): Message {
  const message = new Message({
    id: getDispatchInputMessageId(dispatch.id),
    threadId: slackThreadId,
    text: dispatch.input,
    attachments: [],
    formatted: { type: "root", children: [] },
    metadata: {
      dateSent: new Date(dispatch.createdAtMs),
      edited: false,
    },
    raw: {
      channel: dispatch.destination.channelId,
      team: dispatch.destination.teamId,
      ...(dispatch.destination.threadTs
        ? { thread_ts: dispatch.destination.threadTs }
        : undefined),
    },
    author: {
      userId: dispatch.actor.name,
      userName: dispatch.actor.name,
      fullName: dispatch.actor.name,
      isBot: true,
      isMe: false,
    },
  });
  message.isMention = true;
  return message;
}
