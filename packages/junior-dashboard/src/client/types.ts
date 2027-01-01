import type { ObjectType } from "@sentry/junior-plugin-api";
import type { BundledLanguage } from "shiki/bundle/web";
import type {
  MessageAttachment,
  MessageCard,
  PluginOperationalReportFeed,
  Plugin,
  SkillReport,
} from "@sentry/junior/api/schema";
import type {
  ActorIdentity,
  AgentMessagePeer,
  ThreadReportMessageEvent,
  ThreadFeedItem,
  ThreadSummaryReport,
  ThreadTurnFailureCode,
  ThreadTurnFailureReason,
  InboxItemChangeRecord,
} from "@sentry/junior/api/schema";
import type { ThreadDetailReport } from "@sentry/junior/api/schema";
import type { ThreadEventPresentation } from "@sentry/junior-plugin-api";
import type { DashboardConfig, DashboardIdentity } from "../api/schema";
import type { ArtifactComments } from "@sentry/junior/api/schema";

export type TranscriptViewTextPart =
  | { redacted?: never; text: string; type: "text" }
  | { redacted: true; text?: never; type: "text" };

export type TranscriptViewReasoningPart =
  | { redacted?: never; text: string; type: "reasoning" }
  | { redacted: true; text?: never; type: "reasoning" };

export type TranscriptViewToolCallPart = {
  id: string;
  input?: unknown;
  name: string;
  output?: unknown;
  resultTimestamp?: number | undefined;
  startedTimestamp?: number | undefined;
  status: "completed" | "error" | "running";
  type: "tool_call";
};

export type TranscriptViewSubagentPart = {
  agentName?: string;
  childThreadId: string;
  childKind: "thread" | "task";
  finishedTimestamp?: number;
  id: string;
  status: "aborted" | "blocked" | "completed" | "error" | "running";
  subagentKind: string;
  task?: string;
  title?: string;
  type: "subagent";
};

export type TranscriptViewContextEventPart = {
  mentions?: ActorIdentity[];
  event: {
    createdAt: string;
    type: "compaction";
    modelId?: string;
    summary?: string;
    details?: {
      reason: "capacity" | "distillation";
      estimatedInputTokens: number;
      replacementInputTokens?: number | undefined;
      triggerTokens: number;
      inputLimitTokens: number;
      inputMessageCount: number;
      retainedMessageCount: number;
      summaryChars: number;
    };
  };
  type: "context_event";
};

export type TranscriptViewStructuredEventPart = {
  mentions?: ActorIdentity[];
  name: string;
  namespace: string;
  presentation: ThreadEventPresentation;
  turnId?: string;
  type: "structured_event";
  version: number;
};

export type TranscriptViewAttachmentsDeliveredPart = {
  attachments: MessageAttachment[];
  type: "attachments_delivered";
};

export type TranscriptViewPart =
  | TranscriptViewAttachmentsDeliveredPart
  | TranscriptViewContextEventPart
  | TranscriptViewStructuredEventPart
  | TranscriptViewReasoningPart
  | TranscriptViewSubagentPart
  | TranscriptViewTextPart
  | TranscriptViewToolCallPart;

export type TranscriptViewTurnContext = {
  content: Record<string, unknown>;
  kind: string;
  loadedAt: string;
  pluginName: string;
  turnId: string;
  version: number;
};

export type TranscriptViewMessage = {
  agentMessagePeers?: AgentMessagePeer[];
  cards?: MessageCard[];
  actorIdentity?: ActorIdentity;
  fromParentAgent?: true;
  actorIdentityId?: string;
  contexts?: TranscriptViewTurnContext[];
  delivery?: "defer" | "interrupt";
  eventType?: string;
  eventNamespace?: string;
  eventIdentifier?: string;
  eventObjectType?: ObjectType | undefined;
  eventStatus?: string;
  eventWatchId?: string;
  trustedSummary?: string;
  events?: ThreadReportMessageEvent[];
  explicitMention?: boolean;
  quiet?: true;
  reviewItemChanges?: InboxItemChangeRecord[];
  mentions?: ActorIdentity[];
  context?: boolean;
  messageId?: string;
  pending?: boolean;
  eventId?: string;
  failureCode?: ThreadTurnFailureCode;
  failureReason?: ThreadTurnFailureReason;
  sentryEventUrl?: string;
  attachments?: MessageAttachment[];
  reactions?: string[];
  artifactComments?: ArtifactComments;
  files?: File[];
  parts: TranscriptViewPart[];
  postedTo?: string;
  role: "assistant" | "system" | "tool" | "user";
  source?: "slack" | "web";
  sourceSeq: number;
  timestamp?: number;
};

export type ThreadTranscript = ThreadDetailReport;

export type Thread = {
  activityPreview?: ThreadSummaryReport["activityPreview"] | undefined;
  summary?: ThreadSummaryReport["summary"] | undefined;
  media?: ThreadFeedItem["media"] | undefined;
  links?: ThreadFeedItem["links"] | undefined;
  sidebarAnnotations?: ThreadSummaryReport["sidebarAnnotations"] | undefined;
  archivedAt?: string | null | undefined;
  pinnedAt?: string | null | undefined;
  pinPosition?: number | undefined;
  auxiliaryCosts?: ThreadSummaryReport["auxiliaryCosts"] | undefined;
  channel?: string | undefined;
  channelName?: string | undefined;
  channelNameRedacted?: boolean | undefined;
  canContinueInSlack?: true | undefined;
  deliveryPaused?: boolean | undefined;
  leaveEndsAccess?: true | undefined;
  joined?: boolean | undefined;
  childAgentTotals?: ThreadSummaryReport["childAgentTotals"] | undefined;
  cumulativeDurationMs: number;
  cumulativeUsage?: ThreadSummaryReport["cumulativeUsage"] | undefined;
  displayTitle: string;
  id: string;
  isParticipant: boolean;
  lastMessageAt?: string | undefined;
  lastProgressAt: string;
  lastSeenAt: string;
  locationId?: string | undefined;
  locationUrl?: string | undefined;
  actorIdentity?: ThreadSummaryReport["actorIdentity"] | undefined;
  participants?: ThreadSummaryReport["participants"] | undefined;
  sentryTraceUrl?: string | undefined;
  startedAt: string;
  status: ThreadStatus;
  treeState?: ThreadSummaryReport["treeState"] | undefined;
  watching?: boolean | undefined;
  turnActive: boolean;
  surface: ThreadSummaryReport["surface"];
  traceId?: string | undefined;
  isPriority?: boolean | undefined;
  kind: ThreadSummaryReport["kind"];
  parentThreadId?: string | undefined;
  threads?: Thread[] | undefined;
  omittedThreadCount?: number | undefined;
  visibility?: ThreadSummaryReport["visibility"] | undefined;
  space?: ThreadSummaryReport["space"] | undefined;
};

export type Identity = DashboardIdentity;
export type { DashboardConfig };

export type DashboardCoreData = {
  config: DashboardConfig;
  me: Identity;
};

export type SystemPluginsData = {
  pluginReportsError: boolean;
  pluginReports?: PluginOperationalReportFeed;
  pluginReportsLoading: boolean;
  plugins: Plugin[];
  skills: SkillReport[];
};

export type ThreadStatus = ThreadSummaryReport["status"];

export type CodeBlock = {
  code: string;
  fenced?: boolean;
  language: BundledLanguage;
};
