import { SlackFormatConverter } from "@chat-adapter/slack";
import { stringifyMarkdown, type Message } from "chat";
import { renderAttachmentText } from "@/chat/slack/message/attachments";
import { renderBlockText } from "@/chat/slack/message/blocks";
import {
  hasBlockBesideRichText,
  renderRichTextBlocks,
} from "@/chat/slack/message/rich-text";
import { SLACK_USER_MENTION_RE } from "@/chat/slack/mrkdwn";

export interface MessageContent {
  attachmentText: string;
  hasAttachments: boolean;
  text: string;
  topLevelText: string;
}

function combineText(text: string, attachmentText: string): string {
  const topLevelText = text.trim();
  if (!attachmentText) return topLevelText;
  if (!topLevelText) return attachmentText;
  return `${topLevelText}\n${attachmentText}`;
}

export function replaceTopLevelText(
  content: Pick<MessageContent, "attachmentText">,
  text: string,
): string {
  return combineText(text, content.attachmentText);
}

function readRawBlocks(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return undefined;
  return (raw as Record<string, unknown>)["blocks"];
}

function readRawText(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  const text = (raw as Record<string, unknown>)["text"];
  return typeof text === "string" ? text : "";
}

const slackFormat = new SlackFormatConverter();
const SLACK_ENTITY_RE = /<[@#][A-Z0-9]+(?:\|[^<>]*)?>/g;
const ENTITY_PLACEHOLDER_RE = /\uE000(\d+)\uE001/g;
const SLACK_BROADCAST_RE = /<!(here|channel|everyone)(?:\|[^<>]*)?>/g;

function renderSlackMrkdwn(mrkdwn: string): string {
  const entities: string[] = [];
  const markdown = stringifyMarkdown(
    slackFormat.toAst(
      mrkdwn.replace(
        SLACK_ENTITY_RE,
        (entity) => `\uE000${entities.push(entity) - 1}\uE001`,
      ),
    ),
  );
  return markdown
    .replace(ENTITY_PLACEHOLDER_RE, (_, index) => entities[Number(index)]!)
    .trim();
}

export function renderSlackPlainText(
  mrkdwn: string,
  userNames: ReadonlyMap<string, string>,
): string {
  const labeled = mrkdwn
    .replace(SLACK_USER_MENTION_RE, (mention: string, id: string) => {
      const name = userNames.get(id);
      return name ? `<@${id}|${name.replace(/[<>|]/g, "")}>` : mention;
    })
    .replace(SLACK_BROADCAST_RE, "@$1");
  return slackFormat.extractPlainText(labeled).trim();
}

function renderTopLevelText(
  message: Pick<Message, "formatted" | "raw" | "text">,
): string {
  const blocks = readRawBlocks(message.raw);
  if (hasBlockBesideRichText(blocks)) {
    const text = renderRichTextBlocks(blocks);
    if (text) return text;
  }
  const blockText = renderBlockText(blocks);
  if (
    Array.isArray(blocks) &&
    blocks.some(
      (block: unknown) =>
        typeof block === "object" &&
        block !== null &&
        "type" in block &&
        block.type === "section",
    ) &&
    blockText
  ) {
    return blockText;
  }

  const rawText = readRawText(message.raw);
  if (rawText.trim()) {
    return renderSlackMrkdwn(rawText);
  }

  if (message.formatted.children.length > 0) {
    return stringifyMarkdown(message.formatted).trim();
  }

  return message.text.trim() || blockText;
}

export function parseContent(
  message: Pick<Message, "attachments" | "formatted" | "raw" | "text">,
): MessageContent {
  const topLevelText = renderTopLevelText(message);
  const attachmentText = renderAttachmentText(message.raw);

  return {
    attachmentText,
    hasAttachments: message.attachments.length > 0 || attachmentText.length > 0,
    text: combineText(topLevelText, attachmentText),
    topLevelText,
  };
}

export function slackDisplayText(raw: unknown, sdkText: string): string {
  return parseContent({
    attachments: [],
    formatted: { type: "root", children: [] },
    raw,
    text: sdkText,
  }).text;
}
