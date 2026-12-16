import { useQuery } from "@tanstack/react-query";
import {
  workspaceListSchema,
  workspaceSchema,
} from "@sentry/junior/api/schema";

import { DashboardApiError, fetchDashboardJson } from "../../http";

export const workspacesQueryKey = ["dashboard", "workspaces"] as const;

export function workspaceQueryKey(workspaceId: string | undefined) {
  return ["dashboard", "workspace", workspaceId] as const;
}

export function readWorkspaceApiError(
  error: unknown,
  fallback: string,
): string {
  if (error instanceof DashboardApiError) {
    return error.apiError ?? fallback;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return fallback;
}

export function useWorkspacesData() {
  return useQuery({
    queryKey: workspacesQueryKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(workspaceListSchema, "/api/workspaces", signal),
    retry: false,
  });
}

export function useWorkspaceData(workspaceId: string | undefined) {
  return useQuery({
    enabled: workspaceId !== undefined,
    queryKey: workspaceQueryKey(workspaceId),
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        workspaceSchema,
        `/api/workspaces/${encodeURIComponent(workspaceId!)}`,
        signal,
      ),
    retry: false,
  });
}
