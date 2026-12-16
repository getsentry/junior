import type { JsonValue } from "@earendil-works/pi-ai";

export interface SlackAuthor {
  fullName?: string;
  userId?: string;
  userName?: string;
}

export function person(userId: string, name: string): Required<SlackAuthor> {
  return {
    fullName: `${name} Example`,
    userId,
    userName: name.toLowerCase(),
  };
}

export interface MentionChannel {
  channelId: string;
}

export interface FileInput {
  content?: Buffer;
  mimeType: string;
  name: string;
}

export interface MentionInput {
  kind: "mention";
  afterMs?: number;
  assistantThread?: boolean;
  author?: SlackAuthor;
  channel?: MentionChannel;
  channelType?: "channel" | "im";
  files?: FileInput[];
  forwarded?: string;
  fromApp?: boolean;
  text: string;
}

export interface ThreadMessageInput {
  kind: "thread_message";
  author?: SlackAuthor;
  files?: FileInput[];
  forwarded?: string;
  text: string;
}

export interface AppHomeUnlinkInput {
  kind: "app_home_unlink";
  author?: SlackAuthor;
  provider: string;
}

export interface WebMessageInput {
  kind: "web_message";
  files?: FileInput[];
  lead?: boolean;
  spaceInstructions?: string;
  spaceVisibility?: "public" | "private";
  text: string;
}

export interface InboxItemActionInput {
  kind: "inbox_item_action";
  action: "submit" | "dismiss";
  item: InboxItem | { id: string };
  values?: Record<string, string[]>;
}

export interface InboxItem {
  body: string;
  request?: {
    question?: string;
    fields: (
      | {
          description?: string;
          id: string;
          kind: "choice";
          label: string;
          options: { label: string }[];
        }
      | { description?: string; id: string; kind: "text"; label: string }
    )[];
  };
  title: string;
}

export interface HeartbeatInput {
  kind: "heartbeat";
}

export interface GitHubWebhookInput {
  kind: "github_webhook";
  event: string;
  payload: Record<string, unknown>;
}

export interface CompleteAuthInput {
  kind: "complete_auth";
  author?: SlackAuthor;
  link?: "first";
  provider: string;
}

export type MessageInput = MentionInput | ThreadMessageInput | WebMessageInput;

export type AutomationInput = HeartbeatInput | GitHubWebhookInput;

export type Input =
  | MessageInput
  | InboxItemActionInput
  | AutomationInput
  | CompleteAuthInput
  | AppHomeUnlinkInput;

export interface HistoryToolCall {
  name: string;
  arguments: Record<string, JsonValue>;
  result: JsonValue;
}

export interface HistoryReply {
  kind: "reply";
  text: string;
  toolHistory?: HistoryToolCall[] | undefined;
}

export interface AppMessage {
  kind: "app_message";
  text: string;
}

export type HistoryItem = MessageInput | HistoryReply | AppMessage;

export function slackMention(
  text: string,
  options: {
    afterMs?: number;
    assistantThread?: boolean;
    author?: SlackAuthor;
    channel?: MentionChannel;
    channelType?: "channel" | "im";
    files?: FileInput[];
    forwarded?: string;
    fromApp?: boolean;
  } = {},
): MentionInput {
  return { kind: "mention", text, ...options };
}

export function slackThreadMessage(
  text: string,
  options: {
    author?: SlackAuthor;
    files?: FileInput[];
    forwarded?: string;
  } = {},
): ThreadMessageInput {
  return { kind: "thread_message", text, ...options };
}

export function appHomeUnlink(
  provider: string,
  options: { author?: SlackAuthor } = {},
): AppHomeUnlinkInput {
  return { kind: "app_home_unlink", provider, ...options };
}

export function webMessage(
  text: string,
  options: Pick<
    WebMessageInput,
    "files" | "lead" | "spaceInstructions" | "spaceVisibility"
  > = {},
): WebMessageInput {
  return { kind: "web_message", text, ...options };
}

/** Submit a choice on a real card or a seeded Inbox item. */
export function inboxItemAnswer(
  item: InboxItemActionInput["item"],
  values: Record<string, string[]>,
): InboxItemActionInput {
  return { kind: "inbox_item_action", action: "submit", item, values };
}

export function inboxItemDismiss(item: InboxItem): InboxItemActionInput {
  return { kind: "inbox_item_action", action: "dismiss", item };
}

export function file(
  name: string,
  mimeType: string,
  content: string | Buffer,
): FileInput {
  return { content: Buffer.from(content), mimeType, name };
}

export function unavailableFile(name: string, mimeType: string): FileInput {
  return { mimeType, name };
}

export function heartbeat(): HeartbeatInput {
  return { kind: "heartbeat" };
}

export function githubWebhook(
  event: string,
  payload: Record<string, unknown>,
): GitHubWebhookInput {
  return { kind: "github_webhook", event, payload };
}

export function completeAuth(
  provider: string,
  options: { author?: SlackAuthor; link?: "first" } = {},
): CompleteAuthInput {
  return { kind: "complete_auth", provider, ...options };
}

export function slackAppMessage(text: string): AppMessage {
  return { kind: "app_message", text };
}

export function reply(
  text: string,
  options: { toolHistory?: HistoryReply["toolHistory"] } = {},
): HistoryReply {
  return { kind: "reply", text, ...options };
}
