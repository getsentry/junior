import type { AppContext } from "@/app/context-types";
import type { Actor, Destination, Source } from "@sentry/junior-plugin-api";
import type { UserTokenStore } from "@/chat/credentials/user-token-store";
import { formatProviderLabel } from "@/chat/oauth-flow";
import { AuthorizationPauseError } from "@/chat/services/auth-pause";
import type { ThreadPendingAuthState } from "@/chat/state/thread";
import { parseSandboxEgressAuthRequiredSignal } from "@/chat/sandbox/egress/schemas";
import { type OAuthAuthorization } from "@/chat/oauth-authorization";

export class PluginAuthorizationPauseError extends AuthorizationPauseError {
  constructor(
    provider: string,
    providerDisplayName: string,
    disposition: "link_already_sent" | "link_sent",
    requestText?: string,
  ) {
    super("plugin", provider, providerDisplayName, disposition, requestText);
  }
}

export class PluginCredentialFailureError extends Error {
  readonly provider: string;

  constructor(provider: string, message: string) {
    super(message);
    this.name = "PluginCredentialFailureError";
    this.provider = provider;
  }
}

export interface PluginAuthOrchestrationInput {
  abortAgent: () => void;
  threadId?: string;
  sessionId?: string;
  actorId?: string | undefined;
  actor?: Actor | undefined;
  channelId?: string | undefined;
  destination?: Destination;
  source?: Source;
  threadTs?: string | undefined;
  userMessage?: string;
  pendingAuth?: ThreadPendingAuthState | undefined;
  recordPendingAuth?:
    | ((pendingAuth: ThreadPendingAuthState) => void | Promise<void>)
    | undefined;
  interactiveAuthEnabled?: boolean;
  userTokenStore?: UserTokenStore;
  authorization?: OAuthAuthorization | undefined;
}

export interface PluginAuthOrchestration {
  maybeHandleAuthSignal: (details: unknown) => Promise<void>;
  getPendingPause: () => PluginAuthorizationPauseError | undefined;
}

type PluginAuthRequiredSignal = {
  authorization?: {
    provider: string;
    scope?: string | undefined;
    type: "oauth";
  };
  grant: {
    access: "read" | "write";
    name: string;
    reason?: string | undefined;
  };
  kind: "auth_required" | "unavailable";
  message?: string;
  provider: string;
};

export function pluginAuthRequiredSignal(
  details: unknown,
): PluginAuthRequiredSignal | undefined {
  if (!details || typeof details !== "object") {
    return undefined;
  }
  const signal = (details as { auth_required?: unknown }).auth_required;
  const parsedSignal = parseSandboxEgressAuthRequiredSignal(signal);
  if (!parsedSignal) {
    return undefined;
  }
  return {
    provider: parsedSignal.provider,
    grant: parsedSignal.grant,
    kind: parsedSignal.kind,
    ...(parsedSignal.message ? { message: parsedSignal.message } : undefined),
    ...(parsedSignal.authorization
      ? { authorization: parsedSignal.authorization }
      : undefined),
  };
}

export function pluginAuthTarget(
  app: Pick<AppContext, "catalog">,
  signal: PluginAuthRequiredSignal,
): { provider: string; scope?: string } | PluginCredentialFailureError {
  const { provider, authorization } = signal;
  if (signal.kind === "unavailable") {
    return new PluginCredentialFailureError(
      provider,
      signal.message ??
        `${formatProviderLabel(app, provider)} credentials are unavailable.`,
    );
  }
  if (!authorization) {
    return new PluginCredentialFailureError(
      provider,
      signal.message ??
        `${formatProviderLabel(app, provider)} credentials are required but no OAuth flow is available for this provider.`,
    );
  }
  return {
    provider: authorization.provider,
    ...(authorization.scope ? { scope: authorization.scope } : undefined),
  };
}

export function unconfiguredOAuthFailure(
  app: Pick<AppContext, "catalog">,
  signal: PluginAuthRequiredSignal,
  oauthProvider: string,
): PluginCredentialFailureError | undefined {
  if (app.catalog.getOAuthConfig(oauthProvider)) {
    return undefined;
  }
  return new PluginCredentialFailureError(
    signal.provider,
    signal.message ??
      `${formatProviderLabel(app, signal.provider)} credentials are required but the provider is not configured for OAuth.`,
  );
}

export function privateLinkFailedMessage(providerLabel: string): string {
  return `I need to connect your ${providerLabel} account first, but I wasn't able to send you a private authorization link. Please send me a direct message and try again.`;
}
