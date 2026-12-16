import type { Destination, Source } from "@sentry/junior-plugin-api";
import type { Location } from "@/threads/location";
import type { ThreadPrivacy } from "@/chat/thread-privacy";
import type { StoredSlackActor } from "@/chat/actor";
import type { SessionSource } from "@/chat/source";
import type { AgentTurnUsage } from "@/usage";

export type ThreadSource =
  | "api"
  | "internal"
  | "local"
  | "plugin"
  | "event"
  | "scheduler"
  | "slack"
  | "web";

export type ThreadKind =
  | "thread"
  | "automation"
  | "lead"
  | "task"
  | "quick_question";

export type TopLevelThreadKind = Exclude<ThreadKind, "task">;

export type ChildThreadKind = Extract<ThreadKind, "thread" | "task">;

export type ThreadExecutionStatus =
  | "pending"
  | "running"
  | "paused"
  | "idle"
  | "failed";

export interface ThreadRunMetrics {
  durationMs: number;
  usage?: AgentTurnUsage;
}

export interface ThreadExecution {
  lastCheckpointAtMs?: number | undefined;
  lastEnqueuedAtMs?: number | undefined;
  runId?: string | undefined;
  status: ThreadExecutionStatus;
  updatedAtMs?: number | undefined;
}

export interface Thread {
  /*
   * TODO(dcramer): Move this provider label into Location after stored Thread
   * reads no longer need the legacy destination projection.
   */
  channelName?: string | undefined;
  conversationId: string;
  createdAtMs: number;
  /*
   * TODO(dcramer): Remove this legacy Thread routing field after core reads use
   * Location and provider output uses Delivery.
   */
  destination?: Destination | undefined;
  execution: ThreadExecution;
  executionMetrics?: ThreadRunMetrics & { runId?: string };
  kind: ThreadKind;
  lastActivityAtMs: number;
  parentConversationId?: string;
  rootConversationId?: string;
  spaceId?: string;
  archivedAtMs?: number;
  location?: Location;
  /*
   * TODO(dcramer): Replace this creation-time Actor projection with the stored
   * creator Identity after creator identity writes are complete.
   */
  actor?: StoredSlackActor | undefined;
  /*
   * TODO(dcramer): Keep schemaVersion inside the SQL decoder after callers stop
   * constructing stored Thread values directly.
   */
  schemaVersion: 1;
  /*
   * TODO(dcramer): Rename this creation Source after SQL origin fields become
   * the only stored authority. It is not the Source for the current Turn.
   */
  source?: ThreadSource | undefined;
  /*
   * TODO(dcramer): Remove sessionSource after resume reads the saved Turn
   * Source and all Thread place readers use Location.
   */
  sessionSource?: SessionSource;
  title?: string | undefined;
  summary?: string;
  updatedAtMs: number;
  transcriptPurgedAtMs?: number | undefined;
  stoppedAtMs?: number | undefined;
  deliveryPausedAtMs?: number | undefined;
  visibility?: ThreadPrivacy;
}

export interface ThreadStore {
  createChild(args: {
    childConversationId: string;
    kind: ChildThreadKind;
    parentConversationId: string;
    nowMs?: number;
    source?: ThreadSource;
    title?: string;
  }): Promise<void>;
  get(args: { conversationId: string }): Promise<Thread | undefined>;
  getRunMetrics(args: {
    conversationId: string;
    runId: string;
  }): Promise<ThreadRunMetrics | undefined>;
  getConversationIdByProviderConversation(args: {
    provider: string;
    providerDestinationId: string;
    providerTenantId: string;
    providerConversationId: string;
  }): Promise<string | undefined>;
  bindProviderConversation(args: {
    conversationId: string;
    provider: string;
    providerDestinationId: string;
    providerTenantId: string;
    providerConversationId: string;
  }): Promise<void>;
  claimProviderConversation(args: {
    atMs: number;
    kind?: TopLevelThreadKind;
    conversationId: string;
    provider: string;
    providerDestinationId: string;
    providerTenantId: string;
    providerConversationId: string;
  }): Promise<string>;
  getDestinationVisibility(args: {
    provider: string;
    providerDestinationId: string;
    providerTenantId?: string;
  }): Promise<ThreadPrivacy | undefined>;
  recordDestinationVisibility(args: {
    channelName?: string;
    destination: Destination;
    nowMs?: number;
    visibility: ThreadPrivacy;
  }): Promise<void>;
  findSlackDestinationByName(args: {
    channelName: string;
    teamId: string;
  }): Promise<{ channelId: string; channelName?: string } | undefined>;
  recordActivity(args: {
    activityAtMs?: number;
    channelName?: string | undefined;
    conversationId: string;
    destination?: Destination | undefined;
    nowMs?: number;
    actor?: StoredSlackActor | undefined;
    source?: ThreadSource | undefined;
    sessionSource?: Source;
    title?: string;
    kind?: TopLevelThreadKind;
    spaceId?: string | undefined;
    visibility?: ThreadPrivacy | undefined;
  }): Promise<void>;
  recordExecution(args: {
    actorIdentityId?: string | undefined;
    channelName?: string | undefined;
    conversationId: string;
    createdAtMs: number;
    destination?: Destination | undefined;
    execution: ThreadExecution;
    lastActivityAtMs: number;
    metrics: ThreadRunMetrics | null;
    actor?: StoredSlackActor | undefined;
    source?: ThreadSource | undefined;
    title?: string | undefined;
    updatedAtMs: number;
    visibility?: ThreadPrivacy | undefined;
  }): Promise<void>;
  failLostExecution(args: { conversationId: string }): Promise<void>;
  listByActivity(args?: { limit?: number; offset?: number }): Promise<Thread[]>;
}
