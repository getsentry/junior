import { parseActorUserId } from "@/chat/actor";
import { stripLeadingSteeringOverride } from "@/chat/slack/message-control";
import type { AppContext } from "@/app/context-types";
import {
  readSlackActionToken,
  sealSlackActionToken,
  withoutSlackActionToken,
} from "@/chat/slack/action-token";
import { Message, ThreadImpl as SlackThreadImpl } from "chat";
import { getActiveTraceContext } from "@/chat/logging";
import type { InboundMessage } from "@/turn-steps/inbound-message";
import type { SlackInstallationContext } from "@/chat/slack/adapter-context";
import {
  getMessageAuthorIdentityId,
  isMessageAuthorTrusted,
} from "@/chat/services/message-actor-identity";
import type { InboxItemChangeRecord } from "@/inbox/change-record";
import { createSlackDestination } from "@/chat/destination";
import {
  serializedSlackThreadSchema,
  type SlackMessageMetadata,
  type SlackMessageRoute,
} from "@/chat/slack/message/metadata";

function hasSteeringOverride(text: string): boolean {
  return stripLeadingSteeringOverride(text) !== text;
}

function requireSlackAuthorId(message: Message): string {
  const authorId = parseActorUserId(message.author.userId);
  if (!authorId) {
    throw new Error("Slack message requires an actor user id");
  }
  return authorId;
}

export function slackInboundMessageId(args: {
  threadId: string;
  installation?: SlackInstallationContext | undefined;
  slackId: string;
}): string {
  return [
    "slack",
    args.installation?.teamId ?? args.installation?.enterpriseId ?? "unknown",
    args.threadId,
    args.slackId,
  ].join(":");
}

export function buildSlackInboundMessage(
  app: Pick<AppContext, "config">,
  args: {
    threadId: string;
    installation?: SlackInstallationContext;
    message: Message;
    receivedAtMs: number;
    reviewItemChange?: InboxItemChangeRecord | undefined;
    route: SlackMessageRoute;
    slackThread: SlackThreadImpl;
  },
): InboundMessage {
  const authorId = requireSlackAuthorId(args.message);
  const authorIdentityId = getMessageAuthorIdentityId(args.message);
  const destination = createSlackDestination({
    channelId: args.slackThread.channelId,
    teamId: args.installation?.teamId,
  });
  if (!destination) {
    throw new Error("Slack inbound message requires destination context");
  }
  const hasInterruptOverride = hasSteeringOverride(args.message.text);
  const inboundMessageId = slackInboundMessageId({
    threadId: args.threadId,
    installation: args.installation,
    slackId: args.message.id,
  });
  const token = readSlackActionToken(args.message);
  const thread = serializedSlackThreadSchema.parse(args.slackThread.toJSON());
  return {
    threadId: args.threadId,
    destination,
    inboundMessageId,
    delivery:
      args.message.isMention || hasInterruptOverride ? "interrupt" : "defer",
    source: "slack",
    createdAtMs: args.message.metadata.dateSent.getTime(),
    receivedAtMs: args.receivedAtMs,
    input: {
      text: args.message.text || " ",
      authorId,
      ...(authorIdentityId ? { authorIdentityId } : undefined),
      attachments: args.message.attachments,
      ...(args.reviewItemChange
        ? { reviewItemChange: args.reviewItemChange }
        : undefined),
      metadata: {
        ...(isMessageAuthorTrusted(args.message)
          ? { authorTrusted: true as const }
          : undefined),
        platform: "slack",
        route: args.route,
        installation: args.installation,
        thread: thread.currentMessage
          ? {
              ...thread,
              currentMessage: withoutSlackActionToken(thread.currentMessage),
            }
          : thread,
        message: withoutSlackActionToken(args.message.toJSON()),
        ...(token
          ? {
              sealedActionToken: sealSlackActionToken(
                app,
                { threadId: args.threadId, inboundMessageId },
                token,
              ),
            }
          : undefined),
      } satisfies SlackMessageMetadata,
    },
    traceContext: getActiveTraceContext(),
  };
}
