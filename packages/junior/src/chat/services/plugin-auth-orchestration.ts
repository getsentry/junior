import type { AppContext } from "@/app/context-types";
import type { Actor, Destination, Source } from "@sentry/junior-plugin-api";
import type { UserTokenStore } from "@/chat/credentials/user-token-store";
import { formatProviderLabel, startOAuthFlow } from "@/chat/oauth-flow";
import {
  abandonReplacedPendingAuth,
  canReusePendingAuthLink,
} from "@/chat/services/pending-auth";
import {
  AuthorizationFlowDisabledError,
  AuthorizationPauseError,
} from "@/chat/services/auth-pause";
import type { ThreadPendingAuthState } from "@/chat/state/thread";
import { recordAuthorizationRequested } from "@/threads/projection";
import { parseSandboxEgressAuthRequiredSignal } from "@/chat/sandbox/egress/schemas";
import {
  authorizationId,
  type OAuthAuthorization,
} from "@/chat/oauth-authorization";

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
  conversationId?: string;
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

export function createPluginAuthOrchestration(
  app: Pick<AppContext, "catalog" | "config" | "sql" | "state" | "stores">,
  input: PluginAuthOrchestrationInput,
): PluginAuthOrchestration {
  let pendingPause: PluginAuthorizationPauseError | undefined;

  const startAuthorizationPause = async (
    provider: string,
    options?: {
      scope?: string;
    },
  ): Promise<never> => {
    if (pendingPause) {
      throw pendingPause;
    }
    if (
      !input.actorId ||
      !input.actor ||
      !app.catalog.getOAuthConfig(provider)
    ) {
      throw new Error(`Cannot start plugin authorization for ${provider}`);
    }
    if (input.interactiveAuthEnabled === false) {
      throw new AuthorizationFlowDisabledError("plugin", provider);
    }
    const recordPendingAuth = input.sessionId
      ? input.recordPendingAuth
      : undefined;
    if (input.sessionId && !recordPendingAuth) {
      throw new Error(
        `Missing pending auth recorder for plugin authorization pause "${provider}"`,
      );
    }

    const providerLabel = formatProviderLabel(app, provider);
    const reusingPendingLink = input.sessionId
      ? canReusePendingAuthLink({
          pendingAuth: input.pendingAuth,
          kind: "plugin",
          provider,
          actorId: input.actorId,
          sessionId: input.sessionId,
          ...(options?.scope ? { scope: options.scope } : undefined),
        })
      : false;

    if (!reusingPendingLink) {
      const oauthResult = await startOAuthFlow(app, provider, {
        actorId: input.actorId,
        actor: input.actor,
        channelId: input.channelId,
        destination: input.destination,
        source: input.source,
        threadTs: input.threadTs,
        ...(options?.scope ? { scope: options.scope } : undefined),
        resumeConversationId: input.conversationId,
        resumeSessionId: input.sessionId,
        authorization: input.authorization,
      });

      if (!oauthResult.ok) {
        throw new Error(oauthResult.error);
      }
      if (!oauthResult.delivery) {
        throw new Error(privateLinkFailedMessage(providerLabel));
      }
    }

    if (input.sessionId && recordPendingAuth) {
      const nextPendingAuth: ThreadPendingAuthState = {
        kind: "plugin",
        provider,
        actorId: input.actorId,
        ...(options?.scope ? { scope: options.scope } : undefined),
        sessionId: input.sessionId,
        linkSentAtMs: reusingPendingLink
          ? input.pendingAuth!.linkSentAtMs
          : Date.now(),
      };
      await recordPendingAuth(nextPendingAuth);
      await abandonReplacedPendingAuth(app, {
        conversationId: input.conversationId,
        previousPendingAuth: input.pendingAuth,
        nextPendingAuth,
      });
    }
    if (input.conversationId && input.sessionId) {
      await recordAuthorizationRequested(app, {
        conversationId: input.conversationId,
        kind: "plugin",
        provider,
        actorId: input.actorId,
        authorizationId: authorizationId({
          kind: "plugin",
          provider,
          sessionId: input.sessionId,
        }),
        delivery: reusingPendingLink
          ? "private_link_reused"
          : "private_link_sent",
      });
    }
    pendingPause = new PluginAuthorizationPauseError(
      provider,
      providerLabel,
      reusingPendingLink ? "link_already_sent" : "link_sent",
      input.userMessage,
    );
    input.abortAgent();
    throw pendingPause;
  };

  return {
    maybeHandleAuthSignal: async (details) => {
      const signal = pluginAuthRequiredSignal(details);
      if (!signal) {
        return;
      }

      const { provider } = signal;
      const target = pluginAuthTarget(app, signal);
      if (target instanceof PluginCredentialFailureError) {
        throw target;
      }

      if (!input.actorId || !input.userTokenStore) {
        if (input.interactiveAuthEnabled === false) {
          throw new AuthorizationFlowDisabledError("plugin", provider);
        }
        throw new PluginCredentialFailureError(
          provider,
          signal.message ??
            `${formatProviderLabel(app, provider)} credentials are required. Please connect your ${formatProviderLabel(app, provider)} account and try again.`,
        );
      }

      const unconfigured = unconfiguredOAuthFailure(
        app,
        signal,
        target.provider,
      );
      if (unconfigured) {
        throw unconfigured;
      }

      await startAuthorizationPause(
        target.provider,
        target.scope ? { scope: target.scope } : undefined,
      );
    },
    getPendingPause: () => pendingPause,
  };
}
