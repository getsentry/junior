import {
  formatSlackChannelRedactedLabel,
  resolveSlackChannelContextFromThreadId,
  type SlackChannelVisibility,
} from "@/chat/slack-format/channel-context";
import { parseSlackThreadId } from "@/chat/slack-format/message-context";
import { buildSlackLocationUrl } from "@/chat/slack-format/location-url";
import type { StoredSlackActor } from "@/records/slack-actor";
import type { Thread as StoredThread } from "@/threads/store";
import type { ThreadSource } from "@/records/thread-values";
import { fallbackShortTitle } from "@/threads/short-title";
import {
  slackStatsLocationLabel,
  surfaceFallbackLabel,
} from "./location-labels";
import type {
  ThreadEventHistory,
  ThreadSummaryReport,
  ThreadSurface,
  ThreadUsage,
} from "./schema/thread";
import type { ActorIdentity } from "@/chat/identities/schema/actor-identity";
import type { ThreadReportStatus } from "./schema/status";
import type { SpaceRef } from "@/threads/sql/thread-space";
import { canContinueInSlack } from "@/threads/kind-behavior";
import { leaveEndsAccess, type ThreadAccess } from "./access";
import { canPauseThreadDelivery } from "./delivery-pause";
const PRIVATE_THREAD_LABEL = "Private Thread";

type ThreadProjectionSource = Pick<
  StoredThread,
  | "actor"
  | "archivedAtMs"
  | "channelName"
  | "threadId"
  | "createdAtMs"
  | "deliveryPausedAtMs"
  | "kind"
  | "lastActivityAtMs"
  | "location"
  | "parentThreadId"
  | "source"
  | "stoppedAtMs"
  | "summary"
  | "title"
  | "updatedAtMs"
>;

function privateThreadLabel(
  slackChannel: ReturnType<typeof resolveSlackChannelContextFromThreadId>,
): string {
  if (!slackChannel) {
    return PRIVATE_THREAD_LABEL;
  }
  return slackChannel.visibility === "private"
    ? (formatSlackChannelRedactedLabel(slackChannel) ?? PRIVATE_THREAD_LABEL)
    : PRIVATE_THREAD_LABEL;
}

function surfaceFromThreadId(threadId: string): ThreadSurface {
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- read-only label or link; it does not post
  if (parseSlackThreadId(threadId)) return "slack";
  if (threadId.startsWith("scheduler:")) return "scheduler";
  if (threadId.startsWith("api:")) return "api";
  return "internal";
}

function surfaceFromSource(
  source: ThreadSource | undefined,
  threadId: string,
): ThreadSurface {
  if (
    source === "slack" ||
    source === "api" ||
    source === "web" ||
    source === "scheduler"
  ) {
    return source === "web" ? "api" : source;
  }
  return surfaceFromThreadId(threadId);
}

function locationUrlFromThread(args: {
  canViewPrivateContent: boolean;
  conversation: ThreadProjectionSource;
  teamDomainByTeamId?: ReadonlyMap<string, string>;
}): string | undefined {
  const { conversation } = args;
  if (
    !args.canViewPrivateContent ||
    conversation.location?.provider !== "slack"
  ) {
    return undefined;
  }
  const teamDomain = args.teamDomainByTeamId?.get(conversation.location.teamId);
  const threadTs = conversation.location.threadTs;
  if (!teamDomain || !threadTs) return undefined;
  return buildSlackLocationUrl({
    channelId: conversation.location.channelId,
    teamDomain,
    threadTs,
  });
}

function actorIdentityReport(
  actor: StoredSlackActor | undefined,
): ActorIdentity | undefined {
  if (!actor) return undefined;
  const identity: ActorIdentity = {
    ...(actor.email !== undefined ? { email: actor.email } : undefined),
    ...(actor.fullName !== undefined
      ? { fullName: actor.fullName }
      : undefined),
    ...(actor.slackUserId !== undefined
      ? { slackUserId: actor.slackUserId }
      : undefined),
    ...(actor.slackUserName !== undefined
      ? { slackUserName: actor.slackUserName }
      : undefined),
  };
  return Object.keys(identity).length > 0 ? identity : undefined;
}

function titleFromThread(args: {
  automationTitle?: string | undefined;
  canViewPrivateContent: boolean;
  conversation: ThreadProjectionSource;
  firstHumanMessageText?: string | undefined;
  surface: ThreadSurface;
  visibility?: SlackChannelVisibility | undefined;
}): string {
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- read-only label or link; it does not post
  const slackThread = parseSlackThreadId(args.conversation.threadId);
  const effectiveChannelName = args.conversation.channelName;
  const slackChannel = resolveSlackChannelContextFromThreadId({
    slackThreadId: args.conversation.threadId,
    channelName: effectiveChannelName,
    ...(args.visibility ? { visibility: args.visibility } : undefined),
  });
  const privateLabel = args.canViewPrivateContent
    ? undefined
    : privateThreadLabel(slackChannel);
  return (
    privateLabel ??
    args.conversation.title ??
    args.automationTitle ??
    slackStatsLocationLabel({
      channel: slackThread?.channelId,
      channelName: effectiveChannelName,
    }) ??
    (args.conversation.source === "plugin"
      ? "Automation run"
      : fallbackShortTitle(
          args.firstHumanMessageText ?? "",
          surfaceFallbackLabel(args.surface),
        ))
  );
}

function channelNameFromThread(
  thread: ThreadProjectionSource,
  canViewPrivateContent: boolean,
  visibility?: SlackChannelVisibility,
): string | undefined {
  const effectiveChannelName = thread.channelName;
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- read-only label or link; it does not post
  const slackThread = parseSlackThreadId(thread.threadId);
  if (!effectiveChannelName && !slackThread) {
    return undefined;
  }
  const slackChannel = resolveSlackChannelContextFromThreadId({
    slackThreadId: thread.threadId,
    channelName: effectiveChannelName,
    ...(visibility ? { visibility } : undefined),
  });
  if (!canViewPrivateContent) {
    return privateThreadLabel(slackChannel);
  }
  return effectiveChannelName;
}

function channelNameRedactedFromThread(
  thread: ThreadProjectionSource,
  canViewPrivateContent: boolean,
): boolean {
  const effectiveChannelName = thread.channelName;
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- read-only label or link; it does not post
  const slackThread = parseSlackThreadId(thread.threadId);
  if (!effectiveChannelName && !slackThread) {
    return false;
  }
  return !canViewPrivateContent;
}

export function threadEventHistory(args: {
  canExposePayload: boolean;
  transcriptPurgedAtMs?: number;
}): ThreadEventHistory {
  if (args.transcriptPurgedAtMs !== undefined) {
    return {
      status: "expired",
      expiredAt: new Date(args.transcriptPurgedAtMs).toISOString(),
    };
  }
  return args.canExposePayload
    ? { status: "available" }
    : { status: "redacted", reason: "non_public_conversation" };
}

export function threadSummaryFromStoredThread(args: {
  access?: ThreadAccess | undefined;
  automationTitle?: string | undefined;
  auxiliaryCosts?: ThreadSummaryReport["auxiliaryCosts"] | undefined;
  childAgentTotals?: ThreadSummaryReport["childAgentTotals"];
  conversation: ThreadProjectionSource;
  durationMs: number;
  firstHumanMessageText?: string | undefined;
  locationId?: string;
  pinnedAtMs?: number | undefined;
  pinPosition?: number;
  space?: SpaceRef | null;
  status: ThreadReportStatus;
  teamDomainByTeamId?: ReadonlyMap<string, string>;
  turnActive: boolean;
  usage?: ThreadUsage | undefined;
}): ThreadSummaryReport {
  const { conversation, durationMs, usage } = args;
  const canViewPrivateContent = args.access?.canViewPrivateContent ?? false;
  const accessVisibility = args.access?.visibility;
  const visibility =
    accessVisibility === "public" || accessVisibility === "private"
      ? accessVisibility
      : undefined;
  const surface = surfaceFromSource(conversation.source, conversation.threadId);
  const actorIdentity = actorIdentityReport(conversation.actor);
  const locationUrl = locationUrlFromThread({
    canViewPrivateContent,
    conversation,
    ...(args.teamDomainByTeamId
      ? { teamDomainByTeamId: args.teamDomainByTeamId }
      : undefined),
  });
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- read-only label or link; it does not post
  const slackThread = parseSlackThreadId(conversation.threadId);
  const channelName = channelNameFromThread(
    conversation,
    canViewPrivateContent,
    visibility,
  );
  const channelNameRedacted = channelNameRedactedFromThread(
    conversation,
    canViewPrivateContent,
  );
  const { status } = args;
  return {
    threadId: conversation.threadId,
    cumulativeDurationMs: durationMs,
    displayTitle: titleFromThread({
      automationTitle: args.automationTitle,
      canViewPrivateContent,
      conversation,
      firstHumanMessageText: args.firstHumanMessageText,
      surface,
      visibility,
    }),
    kind: conversation.kind,
    ...(canViewPrivateContent && conversation.summary
      ? { summary: conversation.summary }
      : undefined),
    ...(conversation.parentThreadId
      ? { parentThreadId: conversation.parentThreadId }
      : undefined),
    isParticipant: args.access?.isParticipant ?? false,
    ...(visibility ? { visibility } : undefined),
    ...(args.space !== undefined ? { space: args.space } : undefined),
    lastProgressAt: new Date(
      Math.max(conversation.lastActivityAtMs, conversation.stoppedAtMs ?? 0),
    ).toISOString(),
    lastSeenAt: new Date(conversation.lastActivityAtMs).toISOString(),
    startedAt: new Date(conversation.createdAtMs).toISOString(),
    status,
    turnActive: args.turnActive,
    surface,
    ...(args.auxiliaryCosts
      ? { auxiliaryCosts: args.auxiliaryCosts }
      : undefined),
    ...(usage ? { cumulativeUsage: usage } : undefined),
    ...(args.childAgentTotals
      ? { childAgentTotals: args.childAgentTotals }
      : undefined),
    ...(actorIdentity ? { actorIdentity } : undefined),
    ...(locationUrl ? { locationUrl } : undefined),
    archivedAt:
      conversation.archivedAtMs === undefined
        ? null
        : new Date(conversation.archivedAtMs).toISOString(),
    pinnedAt:
      args.pinnedAtMs === undefined
        ? null
        : new Date(args.pinnedAtMs).toISOString(),
    ...(args.pinPosition === undefined
      ? undefined
      : { pinPosition: args.pinPosition }),
    ...(slackThread ? { channel: slackThread.channelId } : undefined),
    ...(channelName ? { channelName } : undefined),
    ...(channelNameRedacted ? { channelNameRedacted: true } : undefined),
    ...(args.locationId && !channelNameRedacted
      ? { locationId: args.locationId }
      : undefined),
    ...(canContinueInSlack(conversation, args.access)
      ? { canContinueInSlack: true as const }
      : undefined),
    ...(args.access?.rootThreadId === conversation.threadId &&
    leaveEndsAccess(args.access)
      ? { leaveEndsAccess: true as const }
      : undefined),
    ...(args.access?.isParticipant && canPauseThreadDelivery(conversation)
      ? { deliveryPaused: conversation.deliveryPausedAtMs !== undefined }
      : undefined),
  };
}
