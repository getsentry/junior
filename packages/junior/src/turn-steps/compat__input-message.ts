// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. The dashboard reads a person's visible `message`
// meta, such as its author, Source and mention. Ingress builds it with
// main's builders, because only intake has the Slack message or web input.
import type { Message } from "chat";
import type { SlackActor, WebActor } from "@/chat/actor";
import { toStoredConversationMessage } from "@/chat/conversations/messages";
import type { InboxItemChangeRecord } from "@/inbox/change-record";
import { bindMessageInboxItemChange } from "@/inbox/message-change";
import { toConversationMessage } from "@/chat/runtime/conversation-message";
import {
  bindMessageActorIdentity,
  markMessageAuthorTrusted,
} from "@/chat/services/message-actor-identity";
import { webConversationMessage } from "@/chat/task-execution/mailbox-input";
import { webMessageAuthor } from "@/chat/task-execution/mailbox-turn";
import type { SlackConversationRoute } from "@/chat/task-execution/slack-metadata";
import type { InboundMessage } from "@/chat/task-execution/state";
import type { ConversationMessage } from "@/chat/state/conversation";

function storedMeta(message: ConversationMessage) {
  return toStoredConversationMessage(message).meta;
}

/**
 * Whether main's Slack Turn saves the message as an explicit mention: its
 * mention route, which takes DMs, passes one; its other route passes Slack's
 * `isMention`.
 */
export function compat__isExplicitSlackMention(
  route: SlackConversationRoute,
  message: Message,
): boolean {
  return route === "mention" || Boolean(message.isMention);
}

/**
 * Compat: main's visible message meta for a Slack message, as its Turn saves
 * it once its worker binds the author's looked-up Actor and the message's
 * Inbox item change to the message.
 */
export function compat__slackMessageMeta(
  message: Message,
  args: {
    actor: SlackActor;
    explicitMention: boolean;
    reviewItemChange: InboxItemChangeRecord | undefined;
    text: string;
    trusted: boolean;
  },
): Record<string, unknown> | undefined {
  bindMessageActorIdentity(message, args.actor);
  if (args.trusted) {
    markMessageAuthorTrusted(message);
  }
  bindMessageInboxItemChange(message, args.reviewItemChange);
  return storedMeta(
    toConversationMessage({
      entry: message,
      explicitMention: args.explicitMention,
      text: args.text,
    }),
  );
}

/** Compat: main's visible message id and meta for a web message. */
export function compat__webMessage(
  message: InboundMessage,
  actor: WebActor,
): { id: string; meta: Record<string, unknown> | undefined } {
  const visible = webConversationMessage(message, webMessageAuthor(actor));
  return { id: visible.id, meta: storedMeta(visible) };
}
