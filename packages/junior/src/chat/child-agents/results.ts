import type { AgentUpdateStatus } from "./agent-update";

export const CHILD_AGENT_RESULTS = [
  "done",
  "blocked",
  "failed",
] as const satisfies readonly AgentUpdateStatus[];
