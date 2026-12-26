import { Message, type Author } from "chat";

const defaultAuthor: Author = {
  userId: "U-test",
  userName: "testuser",
  fullName: "Test User",
  isBot: false,
  isMe: false,
};

function createTestAuthor(overrides?: Partial<Author>): Author {
  return { ...defaultAuthor, ...overrides };
}

interface SlackRawMessage {
  channel?: string;
  event_ts?: string;
  thread_ts?: string;
  ts?: string;
  [key: string]: unknown;
}

export function createTestMessage(args: {
  text?: string;
  id?: string;
  slackThreadId?: string;
  author?: Partial<Author> | undefined;
  isMention?: boolean;
  attachments?: Message["attachments"];
  dateSent?: Date;
  formatted?: Message["formatted"];
  raw?: SlackRawMessage;
}): Message<SlackRawMessage> {
  const slackThreadId = args.slackThreadId ?? "slack:C0TEST:1700000000.000";
  const threadParts = slackThreadId.split(":");
  const inferredChannel = threadParts.length === 3 ? threadParts[1] : undefined;
  const inferredTs = threadParts.length === 3 ? threadParts[2] : undefined;
  return new Message({
    id: args.id ?? "msg-1",
    threadId: slackThreadId,
    text: args.text ?? "hello",
    author: createTestAuthor(args.author),
    isMention: args.isMention,
    attachments: args.attachments ?? [],
    metadata: { dateSent: args.dateSent ?? new Date(), edited: false },
    formatted: args.formatted ?? { type: "root", children: [] },
    raw: args.raw ?? {
      ...(inferredChannel ? { channel: inferredChannel } : undefined),
      ...(inferredTs ? { ts: inferredTs, thread_ts: inferredTs } : undefined),
    },
  });
}
