// Kept apart from the Conversation store so browser code that imports these
// values does not bundle the store.

/**
 * What a child agent's worker does now, as the dashboard's list of child
 * agents shows it. The words are the Conversation execution status, plus
 * `stopped` after a stop.
 */
export const AGENT_STATUSES = [
  "pending",
  "running",
  "paused",
  "idle",
  "failed",
  "stopped",
] as const;

export type AgentStatus = (typeof AGENT_STATUSES)[number];
