// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Main's readers list person messages that no Turn has
// read as mailbox messages: the stop result, from which the dashboard puts
// the viewer's own text back in the composer, and the pending messages. This
// builds that shape from core inputs that no Turn has read.
import { parseDestination } from "@/chat/destination";
import type { LegacyWebMailboxMetadata } from "@/conversations/web-mailbox";
import type { InboundMessage } from "@/chat/task-execution/state";
import type { SourcedUnreadInput } from "@/core/turn/inbox";
import { compat__personMessageId } from "./compat__message-id";
import {
  slackInputPayloadSchema,
  turnInputPayloadSchema,
} from "./input-payload";

/**
 * Compat: maps unread core person inputs, such as the ones that a stop
 * dropped, to main's mailbox messages, with the metadata fields that the
 * pending messages read. A Slack one gets main's pending text, with the raw
 * mentions. Core keeps no Slack event, so main's receipt cleanup skips a
 * Slack one. Other inputs drop out.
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
    const { text, actor, receivedAtMs, storedAttachments, artifactComments } =
      turnInputPayloadSchema.parse(input.payload);
    const shownText =
      kind === "slack"
        ? slackInputPayloadSchema.parse(input.payload).compat__slackText
        : text;
    const message: InboundMessage = {
      conversationId,
      createdAtMs: input.sentAt.getTime(),
      // Main has no `steer`: its web interrupt steers only its author's Turn.
      delivery: input.delivery === "steer" ? "interrupt" : input.delivery,
      inboundMessageId: input.idempotencyKey,
      input: {
        authorIdentityId: input.actorIdentityId ?? undefined,
        text: shownText,
        ...(storedAttachments ? { attachments: storedAttachments } : undefined),
        ...(artifactComments ? { artifactComments } : undefined),
      },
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
    if (actor.platform === "slack") {
      const destination = parseDestination(input.destination);
      if (destination) message.destination = destination;
      message.input.metadata = {
        platform: "slack",
        message: {
          id: compat__personMessageId(input),
          author: {
            userId: actor.userId,
            ...(actor.userName ? { userName: actor.userName } : undefined),
            ...(actor.fullName ? { fullName: actor.fullName } : undefined),
          },
        },
      };
    }
    return [message];
  });
}
