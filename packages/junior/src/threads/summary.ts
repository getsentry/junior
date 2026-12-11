import {
  formatSlackConversationRedactedLabel,
  resolveSlackConversationContextFromThreadId,
  type SlackConversationVisibility,
} from "@/chat/slack/conversation-context";
import { parseSlackThreadId } from "@/chat/slack/context";
import { buildSlackLocationUrl } from "@/chat/slack/location-url";
import type { StoredSlackActor } from "@/chat/actor";
import { executionIsActive } from "@/threads/sql/status";
import type {
  Thread as StoredConversation,
  ThreadSource,
} from "@/threads/store";
import { fallbackShortTitle } from "@/chat/services/short-title";
import {
  slackStatsLocationLabel,
  surfaceFallbackLabel,
} from "./location-labels";
import type {
  ActorIdentity,
  ThreadEventHistory,
  ThreadSummaryReport,
  ThreadSurface,
  ThreadUsage,
} from "./schema/thread";
import type { ThreadReportStatus } from "./schema/status";
import type { SpaceRef } from "@/spaces/threads";
import { canContinueInSlack } from "@/chat/slack/continue-in-slack";
import { leaveEndsAccess, type ThreadAccess } from "./access";
import { canPauseThreadDelivery } from "./delivery-pause";
const PRIVATE_CONVERSATION_LABEL = "Private Conversation";

type ThreadProjectionSource = Pick<
  StoredConversation,
  | "actor"
  | "archivedAtMs"
  | "channelName"
  | "conversationId"
  | "createdAtMs"
  | "deliveryPausedAtMs"
  | "kind"
  | "lastActivityAtMs"
  | "location"
  | "parentConversationId"
  | "source"
  | "summary"
  | "title"
  | "updatedAtMs"
> & {
  execution: Pick<StoredConversation["execution"], "status" | "updatedAtMs">;
};

function privateThreadLabel(
  slackConversation: ReturnType<
    typeof resolveSlackConversationContextFromThreadId
  >,
): string {
  if (!slackConversation) {
    return PRIVATE_CONVERSATION_LABEL;
  }
  return slackConversation.visibility === "private"
    ? (formatSlackConversationRedactedLabel(slackConversation) ??
        PRIVATE_CONVERSATION_LABEL)
    : PRIVATE_CONVERSATION_LABEL;
}

function surfaceFromThreadId(conversationId: string): ThreadSurface {
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- read-only label or link; it does not post
  if (parseSlackThreadId(conversationId)) return "slack";
  if (conversationId.startsWith("scheduler:")) return "scheduler";
  if (conversationId.startsWith("api:")) return "api";
  return "internal";
}

function surfaceFromSource(
  source: ThreadSource | undefined,
  conversationId: string,
): ThreadSurface {
  if (
    source === "slack" ||
    source === "api" ||
    source === "web" ||
    source === "scheduler"
  ) {
    // Dashboard Conversations share the product api surface label.
    return source === "web" ? "api" : source;
  }
  return surfaceFromThreadId(conversationId);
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
  visibility?: SlackConversationVisibility | undefined;
}): string {
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- read-only label or link; it does not post
  const slackThread = parseSlackThreadId(args.conversation.conversationId);
  const effectiveChannelName = args.conversation.channelName;
  const slackConversation = resolveSlackConversationContextFromThreadId({
    slackThreadId: args.conversation.conversationId,
    channelName: effectiveChannelName,
    ...(args.visibility ? { visibility: args.visibility } : undefined),
  });
  const privateLabel = args.canViewPrivateContent
    ? undefined
    : privateThreadLabel(slackConversation);
  return (
    privateLabel ??
    args.conversation.title ??
    // Read-time fallback while a run's own title is unset. Nothing is stored.
    args.automationTitle ??
    slackStatsLocationLabel({
      channel: slackThread?.channelId,
      channelName: effectiveChannelName,
    }) ??
    // Dispatched runs, such as automation runs, are not internal machinery.
    (args.conversation.source === "plugin"
      ? "Automation run"
      : // Read-time fallback while title generation runs. Nothing is stored.
        fallbackShortTitle(
          args.firstHumanMessageText ?? "",
          surfaceFallbackLabel(args.surface),
        ))
  );
}

function channelNameFromThread(
  conversation: ThreadProjectionSource,
  canViewPrivateContent: boolean,
  visibility?: SlackConversationVisibility,
): string | undefined {
  const effectiveChannelName = conversation.channelName;
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- read-only label or link; it does not post
  const slackThread = parseSlackThreadId(conversation.conversationId);
  if (!effectiveChannelName && !slackThread) {
    return undefined;
  }
  const slackConversation = resolveSlackConversationContextFromThreadId({
    slackThreadId: conversation.conversationId,
    channelName: effectiveChannelName,
    ...(visibility ? { visibility } : undefined),
  });
  if (!canViewPrivateContent) {
    return privateThreadLabel(slackConversation);
  }
  return effectiveChannelName;
}

function channelNameRedactedFromThread(
  conversation: ThreadProjectionSource,
  canViewPrivateContent: boolean,
): boolean {
  const effectiveChannelName = conversation.channelName;
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- read-only label or link; it does not post
  const slackThread = parseSlackThreadId(conversation.conversationId);
  if (!effectiveChannelName && !slackThread) {
    return false;
  }
  return !canViewPrivateContent;
}

/** Describe whether a viewer can read one conversation's retained events. */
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

/** Project one durable conversation and its SQL metrics into the REST summary. */
export function threadSummaryFromStoredThread(args: {
  access?: ThreadAccess | undefined;
  /** Name of the Automation that started this conversation, when known. */
  automationTitle?: string | undefined;
  auxiliaryCosts?: ThreadSummaryReport["auxiliaryCosts"] | undefined;
  childAgentTotals?: ThreadSummaryReport["childAgentTotals"];
  conversation: ThreadProjectionSource;
  durationMs: number;
  /** First human message text, used as the title until one is stored. */
  firstHumanMessageText?: string | undefined;
  locationId?: string;
  pinnedAtMs?: number | undefined;
  pinPosition?: number;
  /** The Space of the root, or null for a one-off. Feed rows and the detail. */
  space?: SpaceRef | null;
  /** The stored status, read with the row. */
  status: ThreadReportStatus;
  teamDomainByTeamId?: ReadonlyMap<string, string>;
  usage?: ThreadUsage | undefined;
}): ThreadSummaryReport {
  const { conversation, durationMs, usage } = args;
  const canViewPrivateContent = args.access?.canViewPrivateContent ?? false;
  const accessVisibility = args.access?.visibility;
  const visibility =
    accessVisibility === "public" || accessVisibility === "private"
      ? accessVisibility
      : undefined;
  const surface = surfaceFromSource(
    conversation.source,
    conversation.conversationId,
  );
  const actorIdentity = actorIdentityReport(conversation.actor);
  const locationUrl = locationUrlFromThread({
    canViewPrivateContent,
    conversation,
    ...(args.teamDomainByTeamId
      ? { teamDomainByTeamId: args.teamDomainByTeamId }
      : undefined),
  });
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- read-only label or link; it does not post
  const slackThread = parseSlackThreadId(conversation.conversationId);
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
    conversationId: conversation.conversationId,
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
    // The summary holds private content, like the title.
    ...(canViewPrivateContent && conversation.summary
      ? { summary: conversation.summary }
      : undefined),
    ...(conversation.parentConversationId
      ? { parentConversationId: conversation.parentConversationId }
      : undefined),
    isParticipant: args.access?.isParticipant ?? false,
    ...(visibility ? { visibility } : undefined),
    ...(args.space !== undefined ? { space: args.space } : undefined),
    lastProgressAt: new Date(
      conversation.execution.updatedAtMs ?? conversation.updatedAtMs,
    ).toISOString(),
    lastSeenAt: new Date(conversation.lastActivityAtMs).toISOString(),
    startedAt: new Date(conversation.createdAtMs).toISOString(),
    status,
    turnActive: executionIsActive(conversation.execution.status),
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
    // What the Conversation menu offers, so a row's menu opens with all of
    // its rows and none appears later.
    ...(canContinueInSlack(conversation, args.access)
      ? { canContinueInSlack: true as const }
      : undefined),
    ...(args.access?.rootConversationId === conversation.conversationId &&
    leaveEndsAccess(args.access)
      ? { leaveEndsAccess: true as const }
      : undefined),
    ...(args.access?.isParticipant && canPauseThreadDelivery(conversation)
      ? { deliveryPaused: conversation.deliveryPausedAtMs !== undefined }
      : undefined),
  };
}
