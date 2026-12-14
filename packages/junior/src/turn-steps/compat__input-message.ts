import type { Message } from "chat";
import type { SlackActor, WebActor } from "@/chat/actor";
import {
  toStoredThreadMessage,
  type NewThreadMessage,
} from "@/threads/messages";
import type { InboxItemChangeRecord } from "@/inbox/change-record";
import { bindMessageInboxItemChange } from "@/inbox/message-change";
import { toThreadMessage } from "@/chat/runtime/thread-message";
import {
  bindMessageActorIdentity,
  bindMessageAuthorIdentityId,
  markMessageAuthorTrusted,
} from "@/chat/services/message-actor-identity";
import { parentMessageAuthor } from "@/chat/child-agents/parent-message";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import type { DispatchRecord } from "@/chat/agent-dispatch/types";
import { dispatchInputMessage } from "@/chat/slack/dispatch-turn";
import { webThreadMessage } from "@/chat/task-execution/mailbox-input";
import { webMessageAuthor } from "@/chat/task-execution/mailbox-turn";
import type { SlackMessageRoute } from "@/chat/task-execution/slack-metadata";
import type { InboundMessage } from "@/chat/task-execution/state";
import type { ThreadMessage } from "@/chat/state/thread";

export type CompatVisibleMessage = Pick<
  NewThreadMessage,
  "authorIdentityId" | "meta"
>;

export function compat__visibleMessage(
  message: ThreadMessage,
): CompatVisibleMessage {
  const { authorIdentityId, meta } = toStoredThreadMessage(message);
  return {
    ...(authorIdentityId ? { authorIdentityId } : undefined),
    ...(meta ? { meta } : undefined),
  };
}

export function compat__isExplicitSlackMention(
  route: SlackMessageRoute,
  message: Message,
): boolean {
  return route === "mention" || Boolean(message.isMention);
}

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
    toThreadMessage({
      entry: message,
      explicitMention: args.explicitMention,
      text: args.text,
    }),
  );
}

export function compat__webMessage(
  message: InboundMessage,
  actor: WebActor,
): { id: string; message: CompatVisibleMessage } {
  const visible = webThreadMessage(message, webMessageAuthor(actor));
  return { id: visible.id, message: compat__visibleMessage(visible) };
}

export function compat__dispatchMessage(
  dispatch: DispatchRecord,
): CompatVisibleMessage {
  const message = dispatchInputMessage(dispatch, "");
  return compat__visibleMessage(
    toThreadMessage({
      entry: message,
      explicitMention: true,
      text: dispatch.input,
    }),
  );
}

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
