import { parseActorUserId } from "@/chat/actor";
import { stripLeadingSteeringOverride } from "@/chat/slack/message-control";
import type { AppContext } from "@/app/context-types";
import {
  readSlackActionToken,
  sealSlackActionToken,
  withoutSlackActionToken,
} from "@/chat/slack/action-token";
import type { SlackAdapter } from "@chat-adapter/slack";
import {
  Message,
  ThreadImpl as SlackThreadImpl,
  type StateAdapter,
} from "chat";
import { getActiveTraceContext, logException } from "@/chat/logging";
import { removeReactionFromMessage } from "@/chat/slack/outbound";
import { getMessageTs } from "@/chat/runtime/slack-message";
import { parseSlackThreadId } from "@/chat/slack/context";
import type { InboundMessage } from "@/chat/task-execution/inbound-message";
import {
  runWithSlackInstallation,
  type SlackInstallationContext,
} from "@/chat/slack/adapter-context";
import {
  getMessageAuthorIdentityId,
  isMessageAuthorTrusted,
} from "@/chat/services/message-actor-identity";
import type { InboxItemChangeRecord } from "@/inbox/change-record";
import { createSlackDestination } from "@/chat/destination";
import { mapBounded } from "@/fan-out";
import {
  parseSlackMetadata,
  serializedSlackThreadSchema,
  type SlackMessageMetadata,
  type SlackMessageRoute,
} from "@/chat/task-execution/slack-metadata";

export async function clearSlackPendingReactions(
  app: Pick<AppContext, "config" | "state">,
  args: {
    getSlackAdapter: () => SlackAdapter;
    messages: readonly InboundMessage[];
    state: StateAdapter;
  },
): Promise<void> {
  const clear = async (record: InboundMessage) => {
    try {
      const metadata = parseSlackMetadata(record.input.metadata);
      if (!metadata || metadata.route !== "mention") return;
      const timestamp = getMessageTs(Message.fromJSON(metadata.message));
      // ast-grep-ignore: no-slack-thread-from-conversation-id -- reads the Slack-native Thread.id of an inbound message
      const target = parseSlackThreadId(metadata.thread.id);
      if (!timestamp || !target) return;
      await runWithSlackInstallation(app, {
        adapter: args.getSlackAdapter(),
        installation: metadata.installation ?? {},
        state: args.state,
        task: () =>
          removeReactionFromMessage(app, {
            channelId: target.channelId,
            timestamp,
            emoji: app.config.slack.processingReactionEmoji,
          }),
      });
    } catch (error) {
      logException(error, "slack.processing.pending_reaction_cleanup.failed", {
        "messaging.message.id": record.inboundMessageId,
      });
    }
  };
  await mapBounded(
    args.messages.filter((record) => record.source === "slack"),
    clear,
  );
}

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
