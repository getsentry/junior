import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import {
  createUserTokenStore,
  issueProviderCredentialLease,
} from "@/chat/capabilities/factory";
import {
  CredentialMintError,
  CredentialUnavailableError,
  ServiceAccountUnavailableError,
} from "@/chat/credentials/broker";
import type {
  PluginAuthorization,
  PluginGitPush,
  PluginGraphqlRequest,
  PluginGrant,
} from "@sentry/junior-plugin-api";
import {
  hasEgressCredentialHooks,
  selectPluginGrant,
  issuePluginCredential,
} from "@/chat/plugins/credential-hooks";
import { mergeHeaderTransforms } from "@/chat/credentials/header-transforms";
import { resolveApiHeaderTransforms } from "@/chat/plugins/auth/api-headers-broker";
import {
  matchesSandboxEgressDomain,
  resolveSandboxEgressProviderForHost,
} from "@/chat/sandbox/egress/policy";
import {
  getSandboxEgressCredentialLease,
  setSandboxEgressCredentialLease,
  type SandboxEgressCredentialContext,
  type SandboxEgressCredentialLease,
} from "@/chat/sandbox/egress/session";

const HTTP_READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const WORKLOAD_IDENTITY_GRANT_NAME = "installation-workload-identity";

export type SandboxEgressGrantSelection =
  | {
      grant: PluginGrant;
      source: "plugin";
    }
  | {
      grant: PluginGrant;
      source: "broker";
    };

export type SandboxEgressCredentialErrorKind = "auth_required" | "unavailable";

export class SandboxEgressCredentialError extends Error {
  readonly authorization?: PluginAuthorization | undefined;
  readonly grant: PluginGrant;
  readonly kind: SandboxEgressCredentialErrorKind;
  readonly provider: string;

  constructor(input: {
    authorization?: PluginAuthorization | undefined;
    grant: PluginGrant;
    kind: SandboxEgressCredentialErrorKind;
    message: string;
    provider: string;
  }) {
    super(input.message);
    this.name = "SandboxEgressCredentialError";
    this.authorization = input.authorization;
    this.grant = input.grant;
    this.kind = input.kind;
    this.provider = input.provider;
  }
}

export function isWorkloadIdentityProvider(
  app: Pick<PluginsContext, "catalog">,
  provider: string,
): boolean {
  return (
    app.catalog.getDefinition(provider)?.manifest.credentials?.type ===
    "workload-identity"
  );
}

function withStaticApiHeaders(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "catalog">,
  lease: SandboxEgressCredentialLease,
): SandboxEgressCredentialLease {
  const manifest = app.catalog.getDefinition(lease.provider)?.manifest;
  if (manifest?.credentials?.type !== "workload-identity") {
    return lease;
  }
  return {
    ...lease,
    headerTransforms: mergeHeaderTransforms([
      ...resolveApiHeaderTransforms(app, manifest),
      ...lease.headerTransforms,
    ]),
  };
}

function defaultGrantForProvider(
  app: Pick<PluginsContext, "plugins" | "catalog">,
  input: {
    method: string;
    provider: string;
  },
): SandboxEgressGrantSelection {
  const access: PluginGrant["access"] = HTTP_READ_METHODS.has(
    input.method.toUpperCase(),
  )
    ? "read"
    : "write";
  return {
    source: "broker",
    grant: {
      name: isWorkloadIdentityProvider(app, input.provider)
        ? WORKLOAD_IDENTITY_GRANT_NAME
        : "default",
      access,
      reason: `sandbox-egress:${input.provider}:${access}`,
    },
  };
}

function hasGenericCredentials(
  app: Pick<PluginsContext, "catalog">,
  provider: string,
): boolean {
  const manifest = app.catalog.getDefinition(provider)?.manifest;
  return Boolean(manifest?.credentials || manifest?.apiHeaders);
}

function oauthAuthorizationForProvider(
  app: Pick<PluginsContext, "catalog">,
  provider: string,
): PluginAuthorization | undefined {
  const oauth = app.catalog.getOAuthConfig(provider);
  return oauth
    ? {
        type: "oauth",
        provider,
        ...(oauth.scope ? { scope: oauth.scope } : undefined),
      }
    : undefined;
}

function credentialSubjectFromContext(
  context: SandboxEgressCredentialContext,
): { type: "user"; userId: string } | undefined {
  return "subject" in context.credentials && context.credentials.subject
    ? { type: "user", userId: context.credentials.subject.userId }
    : undefined;
}

function assertLeaseTransformsOwnedByProvider(
  app: Pick<PluginsContext, "catalog">,
  provider: string,
  lease: Pick<SandboxEgressCredentialLease, "headerTransforms">,
): void {
  for (const transform of lease.headerTransforms) {
    if (
      resolveSandboxEgressProviderForHost(app, transform.domain) !== provider
    ) {
      throw new Error(
        `Credential lease for ${provider} included header transform for unowned domain ${transform.domain}`,
      );
    }
  }
}

export async function selectSandboxEgressGrant(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog">,
  input: {
    bodyText?: string | undefined;
    threadId?: string;
    gitPush?: PluginGitPush;
    graphql?: PluginGraphqlRequest;
    method: string;
    operation?: string;
    provider: string;
    upstreamUrl: URL;
    userOAuthOnly?: boolean;
    withoutCredential?: true;
  },
): Promise<SandboxEgressGrantSelection> {
  if (input.userOAuthOnly) {
    const manifest = app.catalog.getDefinition(input.provider)?.manifest;
    if (!manifest?.credentials || !manifest.oauth) {
      throw new Error(
        `Plugin "${input.provider}" has no user OAuth for user-only egress`,
      );
    }
    return defaultGrantForProvider(app, input);
  }
  if (!hasEgressCredentialHooks(app, input.provider)) {
    return defaultGrantForProvider(app, input);
  }

  const pluginGrant = await selectPluginGrant(app, {
    ...(input.withoutCredential ? { withoutCredential: true } : undefined),
    ...(input.bodyText !== undefined
      ? { bodyText: input.bodyText }
      : undefined),
    ...(input.threadId ? { threadId: input.threadId } : undefined),
    ...(input.gitPush ? { gitPush: input.gitPush } : undefined),
    ...(input.graphql ? { graphql: input.graphql } : undefined),
    ...(input.operation ? { operation: input.operation } : undefined),
    provider: input.provider,
    method: input.method,
    upstreamUrl: input.upstreamUrl,
  });
  if (input.withoutCredential) {
    return defaultGrantForProvider(app, input);
  }
  if (!pluginGrant) {
    if (hasGenericCredentials(app, input.provider)) {
      return defaultGrantForProvider(app, input);
    }
    throw new Error(
      `Plugin "${input.provider}" grantForEgress must return a grant for sandbox egress`,
    );
  }
  return { source: "plugin", grant: pluginGrant };
}

export function authorizationForSandboxEgressGrant(
  app: Pick<PluginsContext, "plugins" | "catalog">,
  provider: string,
  selection: SandboxEgressGrantSelection,
): PluginAuthorization | undefined {
  return selection.source === "broker"
    ? oauthAuthorizationForProvider(app, provider)
    : undefined;
}

export async function sandboxEgressCredentialLease(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog">,
  provider: string,
  selection: SandboxEgressGrantSelection,
  context: SandboxEgressCredentialContext,
  operation?: string,
): Promise<SandboxEgressCredentialLease> {
  const { grant } = selection;
  const cached = await getSandboxEgressCredentialLease(
    app,
    provider,
    grant,
    context,
  );
  if (cached) {
    if (selection.source === "plugin" && cached.grant.access !== grant.access) {
      throw new Error(
        `Cached credential lease for ${provider}/${grant.name} has ${cached.grant.access} access, but ${grant.access} was selected`,
      );
    }
    return withStaticApiHeaders(app, {
      ...cached,
      grant,
    });
  }

  let lease: {
    account?: SandboxEgressCredentialLease["account"];
    authorization?: PluginAuthorization;
    expiresAt: string;
    headerTransforms?: SandboxEgressCredentialLease["headerTransforms"];
  };

  if (selection.source === "plugin") {
    const credentialSubject = credentialSubjectFromContext(context);
    const pluginResult = await issuePluginCredential(app, {
      provider,
      grant,
      actor: context.credentials.actor,
      ...(credentialSubject ? { credentialSubject } : undefined),
      userTokenStore: createUserTokenStore(app),
    });
    if (pluginResult.type === "needed") {
      throw new SandboxEgressCredentialError({
        provider,
        grant,
        kind: "auth_required",
        authorization: pluginResult.authorization,
        message: pluginResult.message,
      });
    }
    if (pluginResult.type === "unavailable") {
      throw new SandboxEgressCredentialError({
        provider,
        grant,
        kind: "unavailable",
        message: pluginResult.message,
      });
    }
    lease = pluginResult.lease;
  } else {
    try {
      lease = await issueProviderCredentialLease(app, {
        context: context.credentials,
        ...(operation ? { operation } : undefined),
        provider,
        reason: grant.reason ?? `sandbox-egress:${provider}:default`,
      });
    } catch (error) {
      if (
        error instanceof CredentialMintError ||
        error instanceof ServiceAccountUnavailableError
      ) {
        throw new SandboxEgressCredentialError({
          provider,
          grant,
          kind: "unavailable",
          message: error.message,
        });
      }
      if (error instanceof CredentialUnavailableError) {
        throw new SandboxEgressCredentialError({
          provider,
          grant,
          kind: "auth_required",
          authorization: authorizationForSandboxEgressGrant(
            app,
            provider,
            selection,
          ),
          message: error.message,
        });
      }
      throw error;
    }
  }

  const headerTransforms = lease.headerTransforms ?? [];
  if (headerTransforms.length === 0) {
    throw new Error(
      `Credential lease for ${provider} did not include header transforms`,
    );
  }
  const leaseExpiresAtMs = Date.parse(lease.expiresAt);
  if (!Number.isFinite(leaseExpiresAtMs) || leaseExpiresAtMs <= Date.now()) {
    throw new Error(`Credential lease for ${provider} is expired`);
  }

  const authorization =
    selection.source === "broker"
      ? oauthAuthorizationForProvider(app, provider)
      : lease.authorization;
  const issuedLease: SandboxEgressCredentialLease = {
    provider,
    grant,
    ...(lease.account ? { account: lease.account } : undefined),
    ...(authorization ? { authorization } : undefined),
    expiresAt: lease.expiresAt,
    headerTransforms,
  };
  assertLeaseTransformsOwnedByProvider(app, provider, issuedLease);
  await setSandboxEgressCredentialLease(app, context, issuedLease);
  return withStaticApiHeaders(app, issuedLease);
}

export function hasSandboxEgressLeaseTransformForHost(
  lease: SandboxEgressCredentialLease,
  host: string,
): boolean {
  return lease.headerTransforms.some((transform) =>
    matchesSandboxEgressDomain(host, transform.domain),
  );
}
