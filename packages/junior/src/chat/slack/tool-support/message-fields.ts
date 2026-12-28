import type {
  SlackChannelMessage,
  SlackThreadReply,
} from "@/chat/slack/channel";
import type { SlackFileRef } from "@/chat/slack-format/message/attachments";
import {
  extractAttachmentFiles,
  renderAttachmentText,
} from "@/chat/slack-format/message/attachments";

export function collectMessageFiles(
  msg: SlackThreadReply | SlackChannelMessage,
): SlackFileRef[] {
  const seen = new Set<string>();
  const files: SlackFileRef[] = [];
  for (const file of [
    ...(msg.files ?? []),
    ...extractAttachmentFiles(msg.attachments),
  ]) {
    if (!file.id || seen.has(file.id)) continue;
    seen.add(file.id);
    files.push(file);
  }
  return files;
}

export function slackMessageFields(
  msg: SlackThreadReply | SlackChannelMessage,
  attachmentIdsBySlackFileId: ReadonlyMap<string, string> = new Map(),
) {
  const attachmentText = renderAttachmentText(msg.attachments);
  const files = collectMessageFiles(msg);

  return {
    slack_ts: msg.ts,
    user: msg.user,
    text: msg.text,
    thread_ts: msg.thread_ts,
    subtype: msg.subtype,
    bot_id: msg.bot_id,
    type: msg.type,
    ...(msg.reactions?.length
      ? {
          reactions: msg.reactions.map((reaction) => ({
            name: reaction.name,
            count: reaction.count,
            users: reaction.users,
          })),
        }
      : undefined),
    ...(attachmentText ? { attachment_text: attachmentText } : undefined),
    ...(files.length
      ? {
          files: files.map((f) => ({
            id: f.id,
            name: f.name,
            mimetype: f.mimetype,
            size: f.size,
            ...(f.id && attachmentIdsBySlackFileId.get(f.id)
              ? { attachment_id: attachmentIdsBySlackFileId.get(f.id) }
              : undefined),
          })),
        }
      : undefined),
  };
}
