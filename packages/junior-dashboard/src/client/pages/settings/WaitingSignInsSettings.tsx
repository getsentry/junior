import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { Link } from "react-router";
import type * as z from "zod";
import {
  signInRequestListSchema,
  startConnectionResponseSchema,
  type signInRequestSchema,
} from "@sentry/junior/api/schema";
import { DashboardApiError, fetchDashboardJson, post } from "../../http";
import { Button } from "../../components/ui/button";
import { StableLabel } from "../../components/ui/stable-label";
import { InlineError } from "../../components/InlineError";
import { Card } from "../../components/layout/Card";
import { threadPath } from "../../threads/threadRoutes";
import { SettingsSection } from "./SettingsPageLayout";

type SignInRequest = z.infer<typeof signInRequestSchema>;

const signInRequestsQueryKey = ["dashboard", "sign-in-requests"] as const;

function signInRequestPath(request: SignInRequest): string {
  return `/api/sign-in-requests/${request.turnId}/${request.kind}/${encodeURIComponent(request.provider)}`;
}

function connectErrorText(error: Error): string {
  return error instanceof DashboardApiError && error.status === 404
    ? "This request no longer waits for a sign-in."
    : "Could not start the sign-in. Try again.";
}

export function WaitingSignInsSettings() {
  const queryClient = useQueryClient();
  const requestsQuery = useQuery({
    queryKey: signInRequestsQueryKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        signInRequestListSchema,
        "/api/sign-in-requests",
        signal,
      ),
    staleTime: 0,
    retry: false,
  });
  const connectMutation = useMutation({
    mutationFn: (input: { path: string; popup: Window | null }) =>
      post(startConnectionResponseSchema, input.path, {}),
    onSuccess: ({ authorizationUrl }, { popup }) => {
      if (!popup) {
        window.location.assign(authorizationUrl);
        return;
      }
      if (popup.closed) return;
      popup.opener = null;
      popup.location.href = authorizationUrl;
    },
    onError: (_error, { popup }) => {
      popup?.close();
      void queryClient.invalidateQueries({
        exact: true,
        queryKey: signInRequestsQueryKey,
      });
    },
  });
  const requests = requestsQuery.data?.signInRequests ?? [];
  const displayedError = connectMutation.isError
    ? connectErrorText(connectMutation.error)
    : !requestsQuery.data && requestsQuery.isError
      ? "Could not load waiting sign-ins. Try again."
      : undefined;
  if (requests.length === 0 && !displayedError) return null;
  const pendingPath = connectMutation.isPending
    ? connectMutation.variables.path
    : undefined;

  return (
    <SettingsSection
      anchor="waiting-sign-ins"
      description="Connect an account to continue the thread that waits for it."
      title="Waiting sign-ins"
    >
      {displayedError ? <InlineError>{displayedError}</InlineError> : null}
      {requests.length === 0 ? null : (
        <Card className="mb-0" variant="raised">
          <ul className="m-0 list-none divide-y divide-dashboard-border-subtle p-0">
            {requests.map((request) => {
              const path = signInRequestPath(request);
              const connecting = pendingPath === path;
              return (
                <li className="flex items-center gap-3 px-5 py-4" key={path}>
                  <KeyRound
                    className="shrink-0 text-dashboard-accent"
                    size={16}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="m-0 truncate text-sm font-semibold">
                      {request.label}
                    </p>
                    <p className="mt-1 mb-0 truncate text-xs text-dashboard-text-muted">
                      <Link
                        className="text-dashboard-text"
                        to={threadPath(request.threadId)}
                      >
                        {request.threadTitle}
                      </Link>
                    </p>
                  </div>
                  <Button
                    aria-busy={connecting}
                    aria-label={`Connect ${request.label} for ${request.threadTitle}`}
                    disabled={connectMutation.isPending}
                    onClick={() => {
                      const popup = window.open("about:blank", "_blank");
                      connectMutation.mutate({ path, popup });
                    }}
                    variant="outline"
                  >
                    <StableLabel labels={["Connecting…", "Connect"]}>
                      {connecting ? "Connecting…" : "Connect"}
                    </StableLabel>
                  </Button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </SettingsSection>
  );
}
