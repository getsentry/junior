import type {
  Event,
  EventData,
  PluginRegistration,
  Source,
  User,
} from "@sentry/junior-plugin-api";
import type { SQLWrapper } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import type { SettledInboxSnooze } from "@/inbox-items/snoozes";
import type { InboxItem } from "@/inbox-items/store";
import type { ThreadSourceTask } from "@/threads/schema/thread";
import type { Thread } from "@/threads/store";
import type { AuthorTrust } from "@/chat/author-trust";
import type { ThreadMessageProvenance } from "@/chat/provenance";
import type { PiMessage } from "@/core/model/pi-messages";
import type { TurnHooks } from "@/chat/core-hooks/turn-hooks";
import type { SandboxRef } from "@/chat/sandbox/ref";
import type { SandboxAccess } from "@/chat/sandbox/sandbox";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";

export interface EventMatchKeysInput {
  data?: EventData;
  eventTypes: string[];
  identifiers: string[];
  namespace: string;
}

export interface EventConsumer {
  hasMatch(events: Event[]): Promise<boolean>;
  matchKeys(input: EventMatchKeysInput): Promise<string[]>;
  receive(event: Event, author: AuthorTrust): Promise<{ startedWork: boolean }>;
}

export interface SettledDispatch {
  errorMessage?: string | undefined;
  id: string;
  metadata?: Record<string, string>;
  plugin: string;
  updatedAtMs: number;
}

export interface TurnStep {
  sandbox: Pick<SandboxAccess, "runActorCommand"> & {
    sandboxRef(): SandboxRef | undefined;
    workspace: SandboxWorkspace;
  };
  threadId: string;
}

export interface TurnStepHooks {
  afterReply(): Promise<void>;
  afterToolCall(toolName: string): void;
  close(): Promise<void>;
}

interface ThreadPurge {
  nowMs: number;
  scrubMetadata: boolean;
  threadIds: string[];
}

export interface RetentionHooks {
  deleteExpired(db: JuniorDatabase, nowMs: number): Promise<void>;
  purgeThreads(db: JuniorDatabase, purge: ThreadPurge): Promise<void>;
  threadIdsToPurge(db: JuniorDatabase, content: "any" | "private"): SQLWrapper;
}

export interface InboxSubjectHooks {
  answered?(input: { item: InboxItem; user: User }): Promise<void>;
  close?(input: {
    nowMs: number;
    status: "done" | "dismissed";
    subjectId: string;
    userId: string;
  }): Promise<void>;
  kind: string;
}

export interface InboxItemHooks {
  changed?(itemIds: readonly string[]): Promise<void>;
  handled?(input: {
    item: InboxItem;
    nowMs: number;
    userId: string;
  }): Promise<void>;
  subject?: InboxSubjectHooks;
  woken?(wakes: readonly SettledInboxSnooze[]): Promise<void>;
}

export interface AutomationHooks {
  canView?(input: { automationId: string; viewer: User }): Promise<boolean>;
  runEnded?(input: { creatorUserId: string }): Promise<void>;
}

export interface DistillableHistory {
  entries: readonly {
    message: PiMessage;
    provenance?: ThreadMessageProvenance | undefined;
    seq: number;
  }[];
  modelId: string;
  replacementSeq?: number | undefined;
  threadId: string;
}

export interface DistilledHistory {
  coveredSeq: number;
  historyVersion: number;
  spanAttributes: Record<string, number>;
  summary: string;
}

export interface HistoryDistillationHooks {
  observe(threadId: string, signal: AbortSignal): Promise<boolean>;
  mayReplaceOnIdle(input: {
    modelId: string;
    prefixTokens: number;
    threadId: string;
  }): Promise<boolean>;
  progress(
    history: DistillableHistory & { duringTurn: boolean; promptTokens: number },
  ): Promise<{ covers: boolean; due: boolean } | undefined>;
  replacement(input: {
    contextWindowTokens: number;
    modelId: string;
    threadId: string;
  }): Promise<DistilledHistory | undefined>;
}

export interface CoreRegistration extends PluginRegistration {
  coreHooks?: {
    automations?: AutomationHooks;
    distillation?: HistoryDistillationHooks;
    dispatchExpired?(dispatch: SettledDispatch): Promise<void>;
    dispatchThreadReady?(input: {
      source: Source;
      threadId: string;
    }): Promise<void>;
    events?: EventConsumer;
    heartbeat?(nowMs: number): Promise<void>;
    inboxItems?: InboxItemHooks;
    personReplied?(reply: {
      person: User;
      text: string;
      threadId: string;
    }): Promise<void>;
    retention?: RetentionHooks;
    threadDeliveryChanged?(change: {
      paused: boolean;
      person: User;
      thread: Thread;
    }): Promise<void>;
    threadRead?(
      db: JuniorDatabase,
      read: { nowMs: number; threadId: string; userId: string },
    ): Promise<void>;
    threadSpaceChanged?(change: { thread: Thread }): Promise<void>;
    threadSource?(input: {
      threadId: string;
      viewer?: User | undefined;
    }): Promise<ThreadSourceTask | undefined>;
    turns?: TurnHooks;
    turnStep?(step: TurnStep): TurnStepHooks | undefined;
  };
}

export interface CoreHooksContext {
  coreRegistrations: CoreRegistration[];
}
