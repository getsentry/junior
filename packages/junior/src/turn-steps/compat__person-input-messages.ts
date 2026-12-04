// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Main's readers list person messages that no Turn has
// read as mailbox messages: the stop result, from which the dashboard puts
// the viewer's own text back in the composer, and the pending messages. This
// builds that shape from core inputs that no Turn has read.
import type { LegacyWebMailboxMetadata } from "@/chat/conversations/web-mailbox";
import type { InboundMessage } from "@/chat/task-execution/state";
import type { SourcedUnreadInput } from "@/core/turn/inbox";
import { turnInputPayloadSchema } from "./input-payload";

/**
 * Compat: maps unread core person inputs, such as the ones that a stop
 * dropped, to main's mailbox messages. A web message gets main's web
 * metadata. A Slack message gets none, because core does not keep the Slack
 * event, so main's receipt cleanup skips it. Other inputs are not person
 * input and drop out.
 */
export function compat__personInputMessages(
  conversationId: string,
  inputs: readonly SourcedUnreadInput[],
): InboundMessage[] {
  return inputs.flatMap((input) => {
    const kind = input.source.kind;
    if (kind !== "web" && kind !== "slack") {
      return [];
    }
    const { text, actor, receivedAtMs } = turnInputPayloadSchema.parse(
      input.payload,
    );
    const message: InboundMessage = {
      conversationId,
      createdAtMs: input.sentAt.getTime(),
      // Main has no `steer`: its web interrupt steers only its author's Turn.
      delivery: input.delivery === "steer" ? "interrupt" : input.delivery,
      inboundMessageId: input.idempotencyKey,
      input: { authorIdentityId: input.actorIdentityId, text },
      // Ingress saves main's receive time; other inputs have only the row's.
      receivedAtMs: receivedAtMs ?? input.receivedAt.getTime(),
      source: kind,
    };
    if (actor.platform !== "web" && actor.platform !== "slack") {
      return [message];
    }
    message.input.authorId = actor.userId;
    if (actor.platform === "web" && actor.email) {
      const metadata: LegacyWebMailboxMetadata = {
        authorEmail: actor.email,
        authorUserId: actor.userId,
        kind: "api_turn",
        messageId: input.idempotencyKey,
      };
      if (actor.fullName) metadata.authorFullName = actor.fullName;
      if (actor.userName) metadata.authorUserName = actor.userName;
      message.input.metadata = metadata;
    }
    return [message];
  });
}
