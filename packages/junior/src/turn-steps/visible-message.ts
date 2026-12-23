import type { WebActor } from "@/chat/actor";
import { toStoredThreadMessage } from "@/threads/messages";
import { toThreadMessage } from "@/threads/slack-message";
import type { DispatchRecord } from "@/chat/agent-dispatch/types";
import { dispatchInputMessage } from "@/turn-steps/dispatch-message";
import { webThreadMessage } from "@/turn-steps/mailbox-input";
import { webMessageAuthor } from "@/turn-steps/mailbox-turn";
import type { InboundMessage } from "@/turn-steps/inbound-message";
import type { ThreadMessage } from "@/threads/thread-state";
import type { VisibleMessage } from "./input-message";

export function toVisibleMessage(message: ThreadMessage): VisibleMessage {
  const { authorIdentityId, meta } = toStoredThreadMessage(message);
  return {
    ...(authorIdentityId ? { authorIdentityId } : undefined),
    ...(meta ? { meta } : undefined),
  };
}

export function webVisibleMessage(
  message: InboundMessage,
  actor: WebActor,
): { id: string; message: VisibleMessage } {
  const visible = webThreadMessage(message, webMessageAuthor(actor));
  return { id: visible.id, message: toVisibleMessage(visible) };
}

export function dispatchVisibleMessage(
  dispatch: DispatchRecord,
): VisibleMessage {
  const message = dispatchInputMessage(dispatch, "");
  return toVisibleMessage(
    toThreadMessage({
      entry: message,
      explicitMention: true,
      text: dispatch.input,
    }),
  );
}
