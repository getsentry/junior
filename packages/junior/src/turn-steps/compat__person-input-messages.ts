import { parseDestination } from "@/chat/destination";
import type { LegacyWebMailboxMetadata } from "@/threads/web-mailbox";
import type { InboundMessage } from "@/chat/task-execution/state";
import type { SourcedUnreadInput } from "@/core/turn/inbox";
import { compat__personMessageId } from "./compat__message-id";
import {
  slackInputPayloadSchema,
  turnInputPayloadSchema,
} from "./input-payload";

export function compat__personInputMessages(
  threadId: string,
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
      conversationId: threadId,
      createdAtMs: input.sentAt.getTime(),
      delivery: input.delivery === "steer" ? "interrupt" : input.delivery,
      inboundMessageId: input.idempotencyKey,
      input: {
        authorIdentityId: input.actorIdentityId ?? undefined,
        text: shownText,
        ...(storedAttachments ? { attachments: storedAttachments } : undefined),
        ...(artifactComments ? { artifactComments } : undefined),
      },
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
