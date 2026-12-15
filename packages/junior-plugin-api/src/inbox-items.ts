import type { PluginCodeChanges } from "./code";
import type { PluginContext } from "./context";
import type { EventPublisher } from "./events";
import type { PluginState } from "./state";
import type { PluginEventToolContext } from "./tools";

export interface PluginInboxSubjectKind {
  kind: string;
  label: string;
  codeChange?: boolean;
  owner: PluginInboxSubjectOwner | "annotation";
  actions?: PluginInboxKindAction[];
  ask?: PluginInboxSubjectAsk;
  assigneeRoles?: boolean;
}

export const PLUGIN_INBOX_ACTION_ICONS = ["wrench"] as const;

export interface PluginInboxKindAction {
  id: string;
  label: string;
  icon?: (typeof PLUGIN_INBOX_ACTION_ICONS)[number];
}

export type PluginInboxSubjectAsk =
  | { label: string }
  | PluginInboxSubjectStoredAsk;

export interface PluginInboxSubjectStoredAsk {
  column: string;
  defaultLabel?: string;
  labels: Readonly<Record<string, string>>;
  subjectId: string;
  table: string;
}

export interface PluginInboxSubjectOwner {
  threadId: string;
  subjectId: string;
  table: string;
}

export interface PluginInboxItemSubject {
  id: string;
  kind: string;
}

export interface PluginReviewNotice {
  assigneeIdentityIds: string[];
  askedIdentityIds: string[];
  body: string;
  subject: PluginInboxItemSubject;
  waitsOnAssignees?: boolean;
}

export interface PluginInboxItemRecord {
  action?: string;
  closedAtMs?: number;
  id: string;
  status: "open" | "done" | "dismissed";
}

export interface PluginInboxItems {
  history(subject: PluginInboxItemSubject): Promise<PluginInboxItemRecord[]>;
  upsert(notice: PluginReviewNotice): Promise<void>;
  close(input: {
    subject: PluginInboxItemSubject;
    reason: string;
    status: "done" | "dismissed";
  }): Promise<boolean>;
}

export class PluginInboxItemOwnerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginInboxItemOwnerError";
  }
}

export interface PluginThreadInboxItems {
  forThread(threadId: string): PluginInboxItems;
}

export interface InboxItemActionHookContext extends PluginContext {
  action: string;
  codeChanges: PluginCodeChanges;
  threadId: string;
  subject: PluginInboxItemSubject;
  events: EventPublisher;
  itemId: string;
  nowMs: number;
  inboxItems: PluginThreadInboxItems;
  state: PluginState;
  watches: PluginThreadWatches;
}

export interface PluginThreadWatches extends PluginEventToolContext {
  watching(input: { eventType: string; identifier: string }): Promise<boolean>;
}
