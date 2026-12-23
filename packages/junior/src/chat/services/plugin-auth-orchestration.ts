import type { PluginsContext } from "@/chat/plugins/context";
import { formatProviderLabel } from "@/chat/oauth-flow";
import { parseSandboxEgressAuthRequiredSignal } from "@/chat/sandbox/egress/schemas";

export class PluginCredentialFailureError extends Error {
  readonly provider: string;

  constructor(provider: string, message: string) {
    super(message);
    this.name = "PluginCredentialFailureError";
    this.provider = provider;
  }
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
  app: Pick<PluginsContext, "catalog">,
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
  app: Pick<PluginsContext, "catalog">,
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
