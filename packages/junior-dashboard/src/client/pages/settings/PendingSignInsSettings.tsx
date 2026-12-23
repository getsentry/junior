import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { Link } from "react-router";
import type * as z from "zod";
import {
  connectSignInRequestResponseSchema,
  signInRequestListSchema,
  type signInRequestSchema,
} from "@sentry/junior/api/schema";
import { fetchDashboardJson, post } from "../../http";
import { Button } from "../../components/ui/button";
import { StableLabel } from "../../components/ui/stable-label";
import { InlineError } from "../../components/InlineError";
import { Card } from "../../components/layout/Card";
import { threadPath } from "../../threads/threadRoutes";
import { formatRelativeTime } from "../../time";
import { SettingsSection } from "./SettingsPageLayout";

type SignInRequest = z.infer<typeof signInRequestSchema>;

const signInRequestsQueryKey = ["dashboard", "sign-in-requests"] as const;

function requestKey({ threadId, turnId, kind, provider }: SignInRequest) {
  return { threadId, turnId, kind, provider };
}

function sameRequest(left: SignInRequest, right: SignInRequest | undefined) {
  return (
    left.turnId === right?.turnId &&
    left.kind === right.kind &&
    left.provider === right.provider
  );
}

export function PendingSignInsSettings() {
  const queryClient = useQueryClient();
  const requestsQuery = useQuery({
    queryKey: signInRequestsQueryKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        signInRequestListSchema,
        "/api/sign-in-requests",
        signal,
      ),
    refetchOnWindowFocus: true,
    retry: false,
  });
  const remove = (done: SignInRequest) =>
    queryClient.setQueryData<{ signInRequests: SignInRequest[] }>(
      signInRequestsQueryKey,
      (current) =>
        current && {
          signInRequests: current.signInRequests.filter(
            (request) => !sameRequest(request, done),
          ),
        },
    );
  const connectMutation = useMutation({
    mutationFn: (input: { request: SignInRequest; popup: Window | null }) =>
      post(
        connectSignInRequestResponseSchema,
        "/api/sign-in-requests/connect",
        requestKey(input.request),
      ),
    onSuccess: (result, { request, popup }) => {
      if (result.status === "resumed") {
        popup?.close();
        remove(request);
        return;
      }
      if (!popup) {
        window.location.assign(result.authorizationUrl);
        return;
      }
      if (popup.closed) return;
      popup.opener = null;
      popup.location.href = result.authorizationUrl;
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
  if (requests.length === 0) return null;
  const connecting = connectMutation.isPending
    ? connectMutation.variables?.request
    : undefined;

  return (
    <SettingsSection
      anchor="waiting-sign-ins"
      description="These requests wait until you connect the account."
      title="Waiting sign-ins"
    >
      {connectMutation.isError ? (
        <InlineError>Could not start the connection. Try again.</InlineError>
      ) : null}
      <Card className="mb-0" variant="raised">
        <ul className="m-0 list-none divide-y divide-dashboard-border-subtle p-0">
          {requests.map((request) => (
            <li
              className="flex items-center gap-3 px-5 py-4"
              key={`${request.turnId}:${request.kind}:${request.provider}`}
            >
              <KeyRound className="shrink-0 text-dashboard-accent" size={16} />
              <div className="min-w-0 flex-1">
                <p className="m-0 truncate text-sm font-semibold">
                  {request.label}
                </p>
                <p className="mt-1 mb-0 truncate text-xs text-dashboard-text-muted">
                  {request.threadTitle ? (
                    <Link
                      className="text-dashboard-text"
                      to={threadPath(request.threadId)}
                    >
                      {request.threadTitle}
                    </Link>
                  ) : (
                    "A thread"
                  )}{" "}
                  · {formatRelativeTime(request.requestedAtMs)}
                </p>
              </div>
              <Button
                aria-busy={sameRequest(request, connecting)}
                aria-label={`Connect ${request.label}`}
                disabled={connectMutation.isPending}
                onClick={() => {
                  const popup = window.open("about:blank", "_blank");
                  connectMutation.mutate({ request, popup });
                }}
                variant="outline"
              >
                <StableLabel labels={["Connecting…", "Connect"]}>
                  {sameRequest(request, connecting) ? "Connecting…" : "Connect"}
                </StableLabel>
              </Button>
            </li>
          ))}
        </ul>
      </Card>
    </SettingsSection>
  );
}
