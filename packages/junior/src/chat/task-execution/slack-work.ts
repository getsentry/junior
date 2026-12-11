import type { AppContext } from "@/app/context-types";
import {
  openSlackActionToken,
  readSlackActionToken,
  sealSlackActionToken,
  withoutSlackActionToken,
  withSlackActionToken,
} from "@/chat/slack/action-token";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { AgentDurability } from "@/chat/agent/types";
import { processingReactionReceiptKey } from "@/chat/providers/slack/processing-reaction";
import {
  Message,
  ThreadImpl as SlackThreadImpl,
  type MessageContext,
  type SerializedThread as SerializedSlackThread,
  type StateAdapter,
} from "chat";
import { getActiveTraceContext, logException } from "@/chat/logging";
import type {
  SlackTurnOptions,
  SteeringCandidateMessage,
} from "@/chat/providers/slack/runtime";
import {
  isCooperativeTurnYieldError,
  isTurnInputDeferredError,
  isTurnInputCommitLostError,
  TurnInputCommitLostError,
} from "@/chat/runtime/turn";
import {
  normalizeIncomingSlackThreadId,
  withNormalizedSlackThreadId,
} from "@/chat/ingress/message-router";
import { rehydrateAttachmentFetchers } from "@/chat/slack/attachment-fetchers";
import { removeReactionFromMessage } from "@/chat/slack/outbound";
import { getMessageTs } from "@/chat/runtime/slack-message";
import { parseSlackThreadId } from "@/chat/slack/context";
import type { InboundMessage } from "@/chat/task-execution/store";
import type {
  ThreadWorkerContext,
  ThreadWorkerResult,
} from "@/chat/task-execution/worker";
import {
  runWithSlackInstallation,
  type SlackInstallationContext,
} from "@/chat/slack/adapter-context";
import {
  bindMessageAuthorIdentityId,
  ensureSlackMessageActorIdentity,
  getMessageAuthorIdentityId,
  isMessageAuthorTrusted,
  markMessageAuthorTrusted,
} from "@/chat/services/message-actor-identity";
import type { InboxItemChangeRecord } from "@/inbox/change-record";
import { bindMessageInboxItemChange } from "@/inbox/message-change";
import { lookupSlackUser } from "@/chat/slack/user";
import { createSlackActor, parseActorUserId } from "@/chat/actor";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import {
  createSlackDestination,
  requireSlackDestination,
} from "@/chat/destination";
import { stripLeadingSteeringOverride } from "@/chat/slack/message-control";
import { turnInputTelemetry } from "@/chat/task-execution/turn-telemetry";
import {
  canJoinTurn,
  canShareTurn,
} from "@/chat/task-execution/attempt-selection";
import type { TurnRecord } from "@/chat/task-execution/checkpoint";
import { supersedeTurnForInput } from "@/chat/task-execution/supersede-turns";
import { mapBounded } from "@/fan-out";
import {
  parseSlackMetadata,
  serializedSlackThreadSchema,
  type SlackConversationMessageMetadata,
  type SlackConversationRoute,
} from "@/chat/task-execution/slack-metadata";

// Slack authors that one backfill looks up at once.
const SLACK_AUTHOR_LOOKUP_CONCURRENCY = 5;

function hasSteeringOverride(text: string): boolean {
  return stripLeadingSteeringOverride(text) !== text;
}

type SlackInboxTurnOptions = SlackTurnOptions & {
  ack: () => Promise<void>;
  isFinalAttempt: boolean;
};

interface SlackInboxTurnRuntime {
  handleNewMention(
    slackThread: SlackThreadImpl,
    message: Message,
    hooks: SlackInboxTurnOptions,
  ): Promise<void>;
  handleSubscribedMessage(
    slackThread: SlackThreadImpl,
    message: Message,
    hooks: SlackInboxTurnOptions,
  ): Promise<void>;
}

export interface CreateSlackConversationWorkerOptions {
  getSlackAdapter: () => SlackAdapter;
  runNextPausedTurn: (
    conversationId: string,
    options: {
      checkIn: () => Promise<boolean>;
      drainSteeringMessages: (
        turn: TurnRecord,
      ) => NonNullable<AgentDurability["drainSteeringMessages"]>;
      shouldYield: () => boolean;
      stopSignal?: AbortSignal | undefined;
    },
  ) => Promise<boolean>;
  runtime: SlackInboxTurnRuntime;
  state: StateAdapter;
}

function requireSlackAuthorId(message: Message): string {
  const authorId = parseActorUserId(message.author.userId);
  if (!authorId) {
    throw new Error("Slack message requires an actor user id");
  }
  return authorId;
}

/** Clear cancelled Slack receipts without failing the stop or cancellation. */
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
      const destination = record.destination;
      await runWithSlackInstallation(app, {
        adapter: args.getSlackAdapter(),
        installation: metadata.installation ?? {},
        state: args.state,
        task: async () => {
          await removeReactionFromMessage(app, {
            channelId: target.channelId,
            timestamp,
            emoji: app.config.slack.processingReactionEmoji,
          });
          if (destination?.platform === "slack") {
            await args.state.delete(
              processingReactionReceiptKey({
                channelId: target.channelId,
                teamId: destination.teamId,
                timestamp,
              }),
            );
          }
        },
      });
    } catch (error) {
      // Receipts are optional UI. Adapter and installation failures must not
      // undo cancellation or prevent cleanup of the other queued messages.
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

function compareInboundMessages(
  left: InboundMessage,
  right: InboundMessage,
): number {
  return (
    left.createdAtMs - right.createdAtMs ||
    left.receivedAtMs - right.receivedAtMs ||
    left.inboundMessageId.localeCompare(right.inboundMessageId)
  );
}

function routeForRecords(records: InboundMessage[]): SlackConversationRoute {
  return records.some((record) => {
    const metadata = parseSlackMetadata(record.input.metadata);
    if (!metadata) {
      throw new Error("Conversation mailbox record is not Slack metadata");
    }
    return metadata.route === "mention";
  })
    ? "mention"
    : "subscribed";
}

/** Rehydrate the Slack message payload before handing it back to runtime code. */
function restoreMessage(
  app: Pick<AppContext, "config">,
  args: {
    adapter: SlackAdapter;
    record: InboundMessage;
  },
): Message {
  const metadata = parseSlackMetadata(args.record.input.metadata);
  if (!metadata) {
    throw new Error("Conversation mailbox record is not a Slack message");
  }

  // Only the run of the message opens its token, for main's search tool.
  const token = metadata.sealedActionToken
    ? openSlackActionToken(app, args.record, metadata.sealedActionToken)
    : undefined;
  const message = Message.fromJSON(
    withSlackActionToken(metadata.message, token),
  );
  message.attachments = message.attachments.map((attachment) =>
    args.adapter.rehydrateAttachment(attachment),
  );
  rehydrateAttachmentFetchers(app, message);
  bindMessageAuthorIdentityId(message, args.record.input.authorIdentityId);
  if (metadata.authorTrusted) {
    markMessageAuthorTrusted(message);
  }
  bindMessageInboxItemChange(message, args.record.input.reviewItemChange);
  return message;
}

async function bindSlackActorIdentities(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
  args: {
    messages: Message[];
    teamId: string;
  },
): Promise<void> {
  const byAuthorId = new Map<string, Message[]>();
  for (const message of args.messages) {
    const authorId = requireSlackAuthorId(message);
    byAuthorId.set(authorId, [...(byAuthorId.get(authorId) ?? []), message]);
  }

  await mapBounded(
    [...byAuthorId],
    async ([authorId, messages]) => {
      const profile = await lookupSlackUser(app, args.teamId, authorId);
      await mapBounded(messages, (message) =>
        ensureSlackMessageActorIdentity(
          message,
          args.teamId,
          async () => profile,
        ),
      );
      if (profile && messages.some(getMessageAuthorIdentityId)) {
        // Ingress resolved the Identity without a profile lookup. Save the
        // profile names on it. Message writes never saved the email.
        await resolveActorIdentityId(
          app,
          app.sql,
          createSlackActor(args.teamId, authorId, {
            fullName: profile.fullName,
            userName: profile.userName,
          }),
        );
      }
    },
    SLACK_AUTHOR_LOOKUP_CONCURRENCY,
  );
}

function restoreSlackThread(args: {
  adapter: SlackAdapter;
  isSubscribedContext: boolean;
  message: Message;
  state: StateAdapter;
  slackThreadJson: SerializedSlackThread;
}): SlackThreadImpl {
  const slackThreadId = normalizeIncomingSlackThreadId(
    args.slackThreadJson.id,
    args.message,
  );
  const message = withNormalizedSlackThreadId(args.message, slackThreadId);
  return new SlackThreadImpl({
    adapter: args.adapter,
    stateAdapter: args.state,
    id: slackThreadId,
    channelId: args.slackThreadJson.channelId,
    channelVisibility: args.slackThreadJson.channelVisibility,
    currentMessage: message,
    initialMessage: message,
    isDM: args.slackThreadJson.isDM,
    isSubscribedContext: args.isSubscribedContext,
  });
}

function getInstallation(records: InboundMessage[]): SlackInstallationContext {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const metadata = parseSlackMetadata(records[index]?.input.metadata);
    if (metadata?.installation) {
      return metadata.installation;
    }
  }
  return {};
}

function getPendingRecords(
  work: { execution: { pendingMessages: InboundMessage[] } } | undefined,
): InboundMessage[] {
  if (!work) {
    return [];
  }
  return work.execution.pendingMessages.sort(compareInboundMessages);
}

/** Build the worker run function for queued Slack conversation work. */
export function createSlackConversationWorker(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "queue"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  options: CreateSlackConversationWorkerOptions,
): (context: ThreadWorkerContext) => Promise<ThreadWorkerResult> {
  return async (context) => {
    const adapter = options.getSlackAdapter();
    const state = options.state;
    await state.connect();

    const records = getPendingRecords({
      execution: { pendingMessages: [...context.attempt.messages] },
    });
    // A Slack interruption that cannot join the active Turn makes the Turn
    // yield at its next safe boundary. The next Run selects the interruption
    // and supersedes the Turn before it starts its own.
    let yieldForSlackInterrupt = false;
    const shouldYield = (): boolean =>
      yieldForSlackInterrupt || context.shouldYield();
    if (records.length === 0) {
      const destination = requireSlackDestination(
        context.destination,
        "Slack paused-turn recovery",
      );
      try {
        await runWithSlackInstallation(app, {
          adapter,
          installation: { teamId: destination.teamId },
          state,
          task: async () => {
            await options.runNextPausedTurn(context.conversationId, {
              // A resumed Run takes no steering. Input that can join its Turn
              // waits for the Run to end.
              drainSteeringMessages: (turn) => async () => {
                await context.attempt.drain(async (pendingRecords) => {
                  yieldForSlackInterrupt ||= pendingRecords.some(
                    (record) =>
                      record.source === "slack" && !canJoinTurn(turn, record),
                  );
                  return [];
                });
                return [];
              },
              shouldYield,
              checkIn: context.checkIn,
              stopSignal: context.stopSignal?.(),
            });
          },
        });
      } catch (error) {
        if (isCooperativeTurnYieldError(error)) {
          return { status: "yielded" } satisfies ThreadWorkerResult;
        }
        if (isTurnInputCommitLostError(error)) {
          return { status: "lost_lease" } satisfies ThreadWorkerResult;
        }
        throw error;
      }
      return { status: "completed" };
    }

    const latestRecord = records[records.length - 1];
    const telemetry = turnInputTelemetry(records);
    if (!latestRecord || !telemetry) {
      return { status: "completed" };
    }
    const latestMetadata = parseSlackMetadata(latestRecord.input.metadata);
    if (!latestMetadata) {
      throw new Error(
        "Latest conversation mailbox record is not Slack metadata",
      );
    }

    if (!(await context.checkIn())) {
      return { status: "lost_lease" };
    }
    await supersedeTurnForInput(app, {
      conversationId: context.conversationId,
      message: latestRecord,
    });

    const turnResult = await runWithSlackInstallation(app, {
      adapter,
      installation: getInstallation(records),
      state,
      task: async () => {
        const destination = requireSlackDestination(
          context.destination,
          "Slack conversation work",
        );
        const messages = records.map((record) =>
          restoreMessage(app, {
            adapter,
            record,
          }),
        );
        await bindSlackActorIdentities(app, {
          messages,
          teamId: destination.teamId,
        });
        const latestMessage = messages[messages.length - 1];
        if (!latestMessage) {
          return;
        }
        const route = routeForRecords(records);
        const slackThread = restoreSlackThread({
          adapter,
          isSubscribedContext: route === "subscribed",
          message: latestMessage,
          state,
          slackThreadJson: latestMetadata.thread,
        });
        const skipped = messages.slice(0, -1);
        const messageContext: MessageContext = {
          skipped,
          totalSinceLastHandler: messages.length,
        };
        let initialMessagesAcked = false;
        const ack = async (): Promise<void> => {
          if (initialMessagesAcked) {
            return;
          }
          try {
            await context.attempt.ack();
            initialMessagesAcked = true;
          } catch {
            throw new TurnInputCommitLostError(
              `Conversation work lease lost before Slack inbox ack for ${context.conversationId}`,
            );
          }
        };
        // Only explicit Slack interruptions that can join the active Turn
        // enter it. Deferred work and steered messages from other sources,
        // such as the dashboard, stay pending for their own Turn.
        const drainSteeringMessages = async (
          accept: (
            messages: SteeringCandidateMessage[],
          ) => Promise<readonly string[]>,
        ): Promise<void> => {
          await context.attempt.drain(async (pendingRecords) => {
            const slackRecords = pendingRecords.filter(
              (record) => record.source === "slack",
            );
            const steering = slackRecords.filter((record) =>
              canShareTurn(latestRecord, record),
            );
            yieldForSlackInterrupt ||= steering.length < slackRecords.length;
            return steering.length > 0
              ? await accept(
                  steering.map((record) => ({
                    inboundMessageId: record.inboundMessageId,
                    message: restoreMessage(app, { adapter, record }),
                  })),
                )
              : [];
          });
        };
        try {
          if (route === "mention") {
            await options.runtime.handleNewMention(slackThread, latestMessage, {
              conversationId: context.conversationId,
              destination,
              messageContext,
              drainSteeringMessages,
              ack,
              isFinalAttempt: context.attempt.isFinalAttempt,
              shouldYield,
              checkIn: context.checkIn,
              stopSignal: context.stopSignal?.(),
              telemetry,
            });
          } else {
            await options.runtime.handleSubscribedMessage(
              slackThread,
              latestMessage,
              {
                conversationId: context.conversationId,
                destination,
                messageContext,
                drainSteeringMessages,
                ack,
                isFinalAttempt: context.attempt.isFinalAttempt,
                shouldYield,
                checkIn: context.checkIn,
                stopSignal: context.stopSignal?.(),
                telemetry,
              },
            );
          }
        } catch (error) {
          if (isTurnInputDeferredError(error)) {
            return { status: "deferred" } satisfies ThreadWorkerResult;
          }
          if (isCooperativeTurnYieldError(error)) {
            return { status: "yielded" } satisfies ThreadWorkerResult;
          }
          if (isTurnInputCommitLostError(error)) {
            return { status: "lost_lease" } satisfies ThreadWorkerResult;
          }
          throw error;
        }
        return undefined;
      },
    });
    if (
      turnResult?.status === "deferred" ||
      turnResult?.status === "yielded" ||
      turnResult?.status === "lost_lease"
    ) {
      return turnResult;
    }

    return { status: "completed" };
  };
}

/** Return the mailbox id of one Slack message or event in a Conversation. */
export function slackInboundMessageId(args: {
  conversationId: string;
  installation?: SlackInstallationContext | undefined;
  slackId: string;
}): string {
  return [
    "slack",
    args.installation?.teamId ?? args.installation?.enterpriseId ?? "unknown",
    args.conversationId,
    args.slackId,
  ].join(":");
}

/** Serialize a Slack message and the active trace into the durable mailbox. */
export function buildSlackInboundMessage(
  app: Pick<AppContext, "config">,
  args: {
    conversationId: string;
    installation?: SlackInstallationContext;
    message: Message;
    receivedAtMs: number;
    reviewItemChange?: InboxItemChangeRecord | undefined;
    route: SlackConversationRoute;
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
    conversationId: args.conversationId,
    installation: args.installation,
    slackId: args.message.id,
  });
  const token = readSlackActionToken(args.message);
  const thread = serializedSlackThreadSchema.parse(args.slackThread.toJSON());
  return {
    conversationId: args.conversationId,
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
                { conversationId: args.conversationId, inboundMessageId },
                token,
              ),
            }
          : undefined),
      } satisfies SlackConversationMessageMetadata,
    },
    traceContext: getActiveTraceContext(),
  };
}
