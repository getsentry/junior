import { useQuery } from "@tanstack/react-query";
import {
  threadChildAgentsReportSchema,
  type ThreadChildAgent,
} from "@sentry/junior/api/schema";

import type { StatusChipTone } from "../components/StatusChip";
import { revalidatedJsonQuery } from "../revalidation";
import { threadSideReadQueryKey } from "./threadSideReads";

const statusTones: Partial<Record<string, StatusChipTone>> = {
  active: "info",
  blocked: "warning",
  completed: "success",
  error: "danger",
  failed: "danger",
  needs_input: "warning",
  running: "info",
  working: "info",
};

export function subagentStatusTone(status: string): StatusChipTone {
  return statusTones[status] ?? "neutral";
}

export function childAgentStatusLabel(
  agent: Pick<ThreadChildAgent, "lastResult" | "status">,
): string {
  return agent.status === "idle"
    ? (agent.lastResult ?? agent.status)
    : agent.status;
}

export function useThreadChildAgents(threadId: string, enabled = true) {
  return useQuery({
    enabled,
    queryFn: revalidatedJsonQuery(
      threadChildAgentsReportSchema,
      `/api/threads/${encodeURIComponent(threadId)}/agents`,
    ),
    queryKey: threadSideReadQueryKey(threadId, "agents"),
    retry: false,
  });
}
