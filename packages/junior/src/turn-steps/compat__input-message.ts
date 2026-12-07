// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. The dashboard reads a person's visible `message`
// meta, such as its author, Source and mention. Ingress builds it with
// main's builders, because only intake has the Slack message or web input.
import type { Message } from "chat";
import type { SlackActor, WebActor } from "@/chat/actor";
import {
  toStoredConversationMessage,
  type NewConversationMessage,
} from "@/conversations/messages";
import type { InboxItemChangeRecord } from "@/inbox/change-record";
import { bindMessageInboxItemChange } from "@/inbox/message-change";
import { toConversationMessage } from "@/chat/runtime/conversation-message";
import {
  bindMessageActorIdentity,
  bindMessageAuthorIdentityId,
  markMessageAuthorTrusted,
} from "@/chat/services/message-actor-identity";
import { parentMessageAuthor } from "@/chat/child-agents/parent-message";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import type { DispatchRecord } from "@/chat/agent-dispatch/types";
import { dispatchInputMessage } from "@/chat/slack/dispatch-turn";
import { webConversationMessage } from "@/chat/task-execution/mailbox-input";
import { webMessageAuthor } from "@/chat/task-execution/mailbox-turn";
import type { SlackConversationRoute } from "@/chat/task-execution/slack-metadata";
import type { InboundMessage } from "@/chat/task-execution/state";
import type { ConversationMessage } from "@/chat/state/conversation";

/** Compat: main's meta and author Identity of an input's visible message. */
export type CompatVisibleMessage = Pick<
  NewConversationMessage,
  "authorIdentityId" | "meta"
>;

/** Compat: the meta and author Identity that main stores for a Message. */
export function compat__visibleMessage(
  message: ConversationMessage,
): CompatVisibleMessage {
  const { authorIdentityId, meta } = toStoredConversationMessage(message);
  return {
    ...(authorIdentityId ? { authorIdentityId } : undefined),
    ...(meta ? { meta } : undefined),
  };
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
 * Compat: main's visible message for a Slack message, as its Turn saves it
 * once its worker binds the author's looked-up Actor and Identity and the
 * message's Inbox item change to the message.
 */
export function compat__slackMessage(
  message: Message,
  args: {
    actor: SlackActor;
    authorIdentityId: string | undefined;
    explicitMention: boolean;
    reviewItemChange: InboxItemChangeRecord | undefined;
    text: string;
    trusted: boolean;
  },
): CompatVisibleMessage {
  bindMessageActorIdentity(message, args.actor);
  bindMessageAuthorIdentityId(message, args.authorIdentityId);
  if (args.trusted) {
    markMessageAuthorTrusted(message);
  }
  bindMessageInboxItemChange(message, args.reviewItemChange);
  return compat__visibleMessage(
    toConversationMessage({
      entry: message,
      explicitMention: args.explicitMention,
      text: args.text,
    }),
  );
}

/** Compat: main's visible message id and message for a web message. */
export function compat__webMessage(
  message: InboundMessage,
  actor: WebActor,
): { id: string; message: CompatVisibleMessage } {
  const visible = webConversationMessage(message, webMessageAuthor(actor));
  return { id: visible.id, message: compat__visibleMessage(visible) };
}

/**
 * Compat: main's visible message for an Automation run's request, as its
 * Slack dispatch Turn saves its synthetic mention. The thread id is not
 * part of what main stores.
 */
export function compat__dispatchMessage(
  dispatch: DispatchRecord,
): CompatVisibleMessage {
  const message = dispatchInputMessage(dispatch, "");
  return compat__visibleMessage(
    toConversationMessage({
      entry: message,
      explicitMention: true,
      text: dispatch.input,
    }),
  );
}

/**
 * Compat: main's parent batch Message names main's parent agent author and
 * the system Identity, and is a mention with the parent's own words as its
 * request text. The Turn that reads it first saves it unreplied.
 */
export function compat__parentMessage(
  parentConversationId: string,
  text: string,
): CompatVisibleMessage {
  const requestText = text.trim();
  return {
    authorIdentityId: SYSTEM_IDENTITY_ID,
    meta: {
      author: parentMessageAuthor(parentConversationId),
      explicitMention: true,
      ...(requestText ? { requestText } : undefined),
    },
  };
}
