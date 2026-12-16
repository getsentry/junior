const DEFAULT_AGENT_NAME = "Assistant";

export function getDashboardAgentName(): string {
  if (typeof window === "undefined") return DEFAULT_AGENT_NAME;
  return window.__JUNIOR_DASHBOARD_AGENT_NAME__?.trim() || DEFAULT_AGENT_NAME;
}

export function agentNamePossessive(
  agentName = getDashboardAgentName(),
): string {
  return agentName.endsWith("s") ? `${agentName}'` : `${agentName}'s`;
}
