/** A Conversation status, as `StatusBadge` shows it. */
export type ConversationStatus =
  | "needs_input"
  | "failed"
  | "working"
  | "idle"
  | "done"
  | "stopped";

/** One node of a `Tree`, with its descendants. */
export interface TreeNode {
  title: string;
  detail?: string;
  status?: ConversationStatus;
  children?: TreeNode[];
}
