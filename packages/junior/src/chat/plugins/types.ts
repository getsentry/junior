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
  reviewContext?: string;
  configKeys: string[];
  domains?: string[];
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
    trustReadOnlyHints?: boolean | null;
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
  dir?: string;
  manifest: PluginManifest;
  packageName?: string;
}
