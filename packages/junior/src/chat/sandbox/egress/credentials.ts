import type { AppContext } from "@/app/context-types";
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

// Module overview: select and issue provider credentials for sandbox egress.
//
// The proxy has already resolved a provider for the upstream host before this
// module runs. A plugin may choose a precise grant from the request method,
// URL, and limited body text; otherwise we fall back to the broker's default
// read/write grant. The result is a short-lived set of header transforms, never
// raw provider credentials inside the sandbox.

const HTTP_READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
// A workload identity token is one deployment-wide bot credential, not a
// per-actor one. The `installation-` prefix makes egress share its lease
// across sandboxes until shortly before it expires, so each request does not
// mint a new token.
const WORKLOAD_IDENTITY_GRANT_NAME = "installation-workload-identity";

/** Describes whether grant selection came from plugin hooks or the broker default. */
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

/**
 * Signals that egress selected a grant but could not issue credential headers.
 *
 * Callers convert this into command-level auth-required state so the agent can
 * request authorization without exposing provider-specific lease internals.
 */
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

/** True when the provider's credential is a host-minted workload identity token. */
export function isWorkloadIdentityProvider(
  app: Pick<AppContext, "catalog">,
  provider: string,
): boolean {
  return (
    app.catalog.getDefinition(provider)?.manifest.credentials?.type ===
    "workload-identity"
  );
}

/**
 * Add a workload identity plugin's static `api-headers` to its lease.
 *
 * The shared lease in host state holds only the minted token. Static values,
 * such as an app API key, resolve from the app's env on each request instead.
 */
function withStaticApiHeaders(
  app: Pick<AppContext, "catalog" | "config">,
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
  app: Pick<AppContext, "catalog" | "plugins">,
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
  app: Pick<AppContext, "catalog">,
  provider: string,
): boolean {
  const manifest = app.catalog.getDefinition(provider)?.manifest;
  return Boolean(manifest?.credentials || manifest?.apiHeaders);
}

function oauthAuthorizationForProvider(
  app: Pick<AppContext, "catalog">,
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
  app: Pick<AppContext, "catalog">,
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

/**
 * Select the grant needed for one outbound request.
 *
 * GitHub GraphQL and other plugin-owned APIs may need body-aware grant choices;
 * providers without hooks use a simple read/write default based on HTTP method.
 * A hook plugin that also declares generic credentials can return no grant to
 * use that default for one request.
 */
export async function selectSandboxEgressGrant(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
  input: {
    bodyText?: string | undefined;
    conversationId?: string;
    gitPush?: PluginGitPush;
    graphql?: PluginGraphqlRequest;
    method: string;
    operation?: string;
    provider: string;
    upstreamUrl: URL;
    /**
     * Use only the credential subject's own stored OAuth token. Plugin grants
     * are skipped, because they can issue an install or app credential.
     */
    userOAuthOnly?: boolean;
    /**
     * Junior adds no credential to this request. The plugin hook still runs
     * so its policy applies, and the returned grant is not used.
     */
    withoutCredential?: true;
  },
): Promise<SandboxEgressGrantSelection> {
  if (input.userOAuthOnly) {
    const manifest = app.catalog.getDefinition(input.provider)?.manifest;
    // Without OAuth the broker falls back to an environment token.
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
    ...(input.conversationId
      ? { conversationId: input.conversationId }
      : undefined),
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

/**
 * Resolve the authorization flow attached to a broker-selected egress grant.
 *
 * Plugin-selected grants can return their own authorization metadata when
 * issuing credentials; broker defaults use the provider OAuth config.
 */
export function authorizationForSandboxEgressGrant(
  app: Pick<AppContext, "catalog" | "plugins">,
  provider: string,
  selection: SandboxEgressGrantSelection,
): PluginAuthorization | undefined {
  return selection.source === "broker"
    ? oauthAuthorizationForProvider(app, provider)
    : undefined;
}

/**
 * Return credential header transforms for a selected grant.
 *
 * Only shared installation grants are remembered on the host. User and other
 * grants always issue from the live credential source so a saved login change
 * cannot leave stale auth headers in place. The sandbox context only authorizes
 * the request.
 */
export async function sandboxEgressCredentialLease(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
  provider: string,
  selection: SandboxEgressGrantSelection,
  context: SandboxEgressCredentialContext,
  /** Operation that plugin host code named. Sandbox commands name none. */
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
    // Normalize broker credential-needed failures into the egress error shape.
    // All CredentialUnavailableError throws in oauth-bearer-broker are user-actionable
    // (missing token, scope gap, expired connection) and should trigger OAuth re-auth.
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

/** Return whether a credential lease can modify requests to the target host. */
export function hasSandboxEgressLeaseTransformForHost(
  lease: SandboxEgressCredentialLease,
  host: string,
): boolean {
  return lease.headerTransforms.some((transform) =>
    matchesSandboxEgressDomain(host, transform.domain),
  );
}
