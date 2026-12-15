export type ConversationStatus =
  | "needs_input"
  | "failed"
  | "working"
  | "idle"
  | "done"
  | "stopped";

export interface TreeNode {
  title: string;
  detail?: string;
  status?: ConversationStatus;
  children?: TreeNode[];
}
