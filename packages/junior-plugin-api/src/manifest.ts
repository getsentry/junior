import type { Audience } from "./tools";

export interface PluginOAuthConfig {
  authorizeEndpoint: string;
  authorizeParams?: Record<string, string>;
  clientIdEnv: string;
  clientSecretEnv: string;
  scope?: string;
  treatEmptyScopeAsUnreported?: boolean;
  tokenAuthMethod?: "body" | "basic";
  tokenEndpoint: string;
  tokenExtraHeaders?: Record<string, string>;
}

export interface PluginOAuthBearerCredentials {
  apiHeaders?: Record<string, string>;
  authTokenEnv?: string;
  authTokenPlaceholder?: string;
  domains: string[];
  type: "oauth-bearer";
}

export type PluginWorkloadIdentityHeader =
  | "Authorization"
  | "Proxy-Authorization"
  | "X-Serverless-Authorization";

export type PluginGcpWorkloadIdentityToken =
  | { audience: string; token: "id-token" }
  | { audience: string; token: "service-account-jwt" }
  | { scopes: string[]; token: "access-token" };

export type PluginGcpWorkloadIdentityConfig = PluginGcpWorkloadIdentityToken & {
  serviceAccount: string;
  workloadIdentityProvider: string;
};

export interface PluginAzureWorkloadIdentityConfig {
  clientId: string;
  scope: string;
  tenantId: string;
}

export type PluginWorkloadIdentityCredentials = {
  domains: string[];
  header?: PluginWorkloadIdentityHeader;
  type: "workload-identity";
} & (
  | { azure?: never; gcp: PluginGcpWorkloadIdentityConfig }
  | { azure: PluginAzureWorkloadIdentityConfig; gcp?: never }
);

export type PluginCredentials =
  | PluginOAuthBearerCredentials
  | PluginWorkloadIdentityCredentials;

export interface PluginNpmRuntimeDependency {
  package: string;
  type: "npm";
  version: string;
}

export interface PluginSystemRuntimeDependency {
  package: string;
  type: "system";
}

export interface PluginSystemRuntimeDependencyFromUrl {
  sha256: string;
  type: "system";
  url: string;
}

export type PluginRuntimeDependency =
  | PluginNpmRuntimeDependency
  | PluginSystemRuntimeDependency
  | PluginSystemRuntimeDependencyFromUrl;

export interface PluginRuntimePostinstallCommand {
  args?: string[];
  cmd: string;
  sudo?: boolean;
}

export interface PluginMcpAuthConfig {
  issuer: string;
  keyId: string;
  privateKeyEnv: string;
}

export interface PluginMcpOAuthClientConfig {
  authorizeParams?: Record<string, string>;
  clientIdEnv: string;
  clientSecretEnv: string;
  scope?: string;
}

export interface PluginMcpGuardianConfig {
  audience?: Audience;
  skipReview?: string[];
}

export interface PluginMcpConfig {
  allowedTools?: string[];
  guardian?: PluginMcpGuardianConfig;
  auth?: PluginMcpAuthConfig;
  headers?: Record<string, string>;
  oauthClient?: PluginMcpOAuthClientConfig;
  transport: "http";
  trustReadOnlyHints?: boolean;
  url: string;
  viewerTools?: string[];
  wrappedTools?: string[];
}

export interface PluginAccountsConfig {
  userOAuth?: boolean;
  serviceAccount?: PluginServiceAccountConfig;
}

export type PluginServiceAccountConfig =
  | {
      tools: string[];
      operations?: never;
    }
  | {
      operations: string[];
      tools?: never;
    };

export interface PluginEnvVarDeclaration {
  default?: string;
  exposeToCommandEnv?: boolean;
}

export interface PluginManifest {
  accounts?: PluginAccountsConfig;
  apiHeaders?: Record<string, string>;
  commandEnv?: Record<string, string>;
  configKeys?: string[];
  credentials?: PluginCredentials;
  description: string;
  displayName: string;
  domains?: string[];
  domainsAudience?: Audience;
  envVars?: Record<string, PluginEnvVarDeclaration>;
  mcp?: PluginMcpConfig;
  name: string;
  oauth?: PluginOAuthConfig;
  reviewContext?: string;
  runtimeDependencies?: PluginRuntimeDependency[];
  runtimePostinstall?: PluginRuntimePostinstallCommand[];
  target?: {
    commandFlags?: string[];
    configKey: string;
    type: string;
  };
  toolsSendNoCredential?: boolean;
}
