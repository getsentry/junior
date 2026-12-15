import type {
  Audience,
  PluginAccountsConfig,
  PluginMcpConfig,
  PluginRuntimeDependency,
  PluginRuntimePostinstallCommand,
  PluginServiceAccountConfig,
  PluginWorkloadIdentityCredentials,
} from "@sentry/junior-plugin-api";
import type { UserTokenStore } from "@/chat/credentials/user-token-store";

export type {
  PluginAccountsConfig,
  PluginServiceAccountConfig,
  PluginNpmRuntimeDependency,
  PluginMcpConfig,
  PluginRuntimeDependency,
  PluginRuntimePostinstallCommand,
  PluginSystemRuntimeDependency,
  PluginSystemRuntimeDependencyFromUrl,
} from "@sentry/junior-plugin-api";

export interface PluginOAuthConfig {
  clientIdEnv: string;
  clientSecretEnv: string;
  authorizeEndpoint: string;
  tokenEndpoint: string;
  scope?: string;
  /**
   * Set true when the provider returns an empty scope string even for authorized
   * grants (e.g. GitHub App user-to-server tokens always return `scope: ""`
   * regardless of what was requested). When enabled, an empty response scope
   * uses the configured `scope` value instead of being treated as
   * "no scopes granted".
   */
  treatEmptyScopeAsUnreported?: boolean;
  authorizeParams?: Record<string, string>;
  tokenAuthMethod?: "body" | "basic";
  tokenExtraHeaders?: Record<string, string>;
}

export interface OAuthProviderConfig extends PluginOAuthConfig {
  callbackPath: string;
}

export interface OAuthBearerCredentials {
  type: "oauth-bearer";
  domains: string[];
  apiHeaders?: Record<string, string>;
  /** Env var of a host token, and the Sandbox placeholder's name. Optional with `oauth`. */
  authTokenEnv?: string;
  authTokenPlaceholder?: string;
}

export type WorkloadIdentityCredentials = PluginWorkloadIdentityCredentials;

export type PluginCredentials =
  | OAuthBearerCredentials
  | WorkloadIdentityCredentials;

export interface PluginEnvVarDeclaration {
  default?: string;
  exposeToCommandEnv?: boolean;
}

export interface PluginManifest {
  name: string;
  displayName: string;
  description: string;
  /** Destination facts for action review. Only Guardian reads them. */
  reviewContext?: string;
  configKeys: string[];
  domains?: string[];
  /** Who can read what Sandbox requests send to `domains`, for Guardian. */
  domainsAudience?: Audience;
  apiHeaders?: Record<string, string>;
  commandEnv?: Record<string, string>;
  envVars?: Record<string, PluginEnvVarDeclaration>;
  credentials?: PluginCredentials;
  runtimeDependencies?: PluginRuntimeDependency[];
  runtimePostinstall?: PluginRuntimePostinstallCommand[];
  mcp?: PluginMcpConfig;
  oauth?: PluginOAuthConfig;
  accounts?: PluginAccountsConfig;
  target?: {
    type: string;
    configKey: string;
    commandFlags?: string[];
  };
  /** See `toolsSendNoCredential` in the plugin API manifest. */
  toolsSendNoCredential?: boolean;
}

type PluginRuntimeDependencyConfig =
  | {
      type: "npm";
      package: string;
      version?: string;
    }
  | {
      type: "system";
      package: string;
    }
  | {
      type: "system";
      url: string;
      sha256: string;
    };

interface PluginOAuthConfigPatch extends Omit<
  Partial<PluginOAuthConfig>,
  "authorizeParams" | "tokenExtraHeaders"
> {
  authorizeParams?: Record<string, string | null> | null;
  tokenExtraHeaders?: Record<string, string | null> | null;
}

type PluginCredentialConfigBase = {
  domains?: string[];
  authTokenEnv?: string;
  authTokenPlaceholder?: string | null;
};

type PluginCredentialConfig = PluginCredentialConfigBase & {
  apiHeaders?: Record<string, string | null> | null;
  type?: "oauth-bearer";
};

/** Install-level changes applied to one plugin manifest before validation. */
export interface PluginManifestConfig {
  displayName?: string;
  description?: string;
  reviewContext?: string | null;
  configKeys?: string[];
  domains?: string[] | null;
  domainsAudience?: Audience | null;
  apiHeaders?: Record<string, string | null> | null;
  commandEnv?: Record<string, string | null> | null;
  envVars?: Record<string, PluginEnvVarDeclaration | null> | null;
  credentials?: PluginCredentialConfig | null;
  runtimeDependencies?: PluginRuntimeDependencyConfig[] | null;
  runtimePostinstall?: PluginRuntimePostinstallCommand[] | null;
  mcp?: {
    transport?: "http";
    url?: string;
    headers?: Record<string, string | null> | null;
    auth?: PluginMcpConfig["auth"];
    oauthClient?: PluginMcpConfig["oauthClient"];
    allowedTools?: string[] | null;
    wrappedTools?: string[] | null;
    guardian?: PluginMcpConfig["guardian"] | null;
    viewerTools?: string[] | null;
  } | null;
  oauth?: PluginOAuthConfigPatch | null;
  accounts?: {
    userOAuth?: boolean | null;
    serviceAccount?: PluginServiceAccountConfig | null;
  } | null;
  target?: {
    type?: string;
    configKey?: string;
    commandFlags?: string[] | null;
  } | null;
  toolsSendNoCredential?: boolean | null;
}

/** Install-level plugin package list and manifest override catalog. */
export interface PluginCatalogConfig {
  inlineManifests?: InlinePluginManifestDefinition[] | undefined;
  packages?: string[];
  manifests?: Record<string, PluginManifestConfig>;
}

export interface PluginBrokerDeps {
  userTokenStore: UserTokenStore;
}

export interface PluginDefinition {
  manifest: PluginManifest;
  dir: string;
  migrationsDir?: string;
  skillsDir?: string;
}

export interface InlinePluginManifestDefinition {
  /** Local manifest directory when the plugin does not come from a package. */
  dir?: string;
  manifest: PluginManifest;
  packageName?: string;
}
