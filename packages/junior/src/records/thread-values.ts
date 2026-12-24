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

export type StoredThreadStatus =
  | "working"
  | "needs_input"
  | "failed"
  | "stopped"
  | "idle"
  | "done";

export type TopLevelThreadKind = Exclude<ThreadKind, "task">;

export type ChildThreadKind = Extract<ThreadKind, "thread" | "task">;

/*
 * TODO(dcramer): Rename ConversationPrivacy to ConversationVisibility after all
 * readers use Thread visibility instead of legacy Destination rows.
 */
export type ThreadPrivacy = "public" | "private";
