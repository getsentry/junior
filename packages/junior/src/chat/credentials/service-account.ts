import type { AppContext } from "@/app/context-types";
import {
  deleteMcpServiceAccountCredentials,
  finishMcpServiceAccountSignIn,
  getMcpServiceAccountCredentials,
  startMcpServiceAccountSignIn,
} from "@/chat/mcp/service-account";
import {
  deleteOAuthServiceAccountCredentials,
  finishOAuthServiceAccountSignIn,
  getOAuthServiceAccountCredentials,
  startOAuthServiceAccountSignIn,
} from "@/chat/plugins/auth/oauth-service-account";
import type { PluginDefinition, PluginManifest } from "@/chat/plugins/types";

export type ServiceAccountRequest = { tool: string } | { operation: string };

export function serviceAccountAllows(
  manifest: Pick<PluginManifest, "accounts">,
  request: ServiceAccountRequest,
): boolean {
  const serviceAccount = manifest.accounts?.serviceAccount;
  return "tool" in request
    ? (serviceAccount?.tools?.includes(request.tool) ?? false)
    : (serviceAccount?.operations?.includes(request.operation) ?? false);
}

export function serviceAccountOnly(
  manifest: Pick<PluginManifest, "accounts">,
): boolean {
  return manifest.accounts?.userOAuth === false;
}

export interface ServiceAccountStatus {
  provider: string;
  displayName: string;
  userOAuth: boolean;
  tools: string[];
  readOnlyTools: boolean;
  operations: string[];
  connected: boolean;
  connectedAt?: string;
  connectedBy?: string;
}

export function serviceAccountPlugins(
  plugins: PluginDefinition[],
): PluginDefinition[] {
  return plugins.filter((plugin) => plugin.manifest.accounts?.serviceAccount);
}

export async function getServiceAccountStatus(
  app: Pick<AppContext, "config" | "state">,
  plugin: PluginDefinition,
): Promise<ServiceAccountStatus> {
  const { manifest } = plugin;
  const serviceAccount = manifest.accounts?.serviceAccount;
  if (!serviceAccount) {
    throw new Error(`Plugin ${manifest.name} does not allow a service account`);
  }
  const credentials = manifest.mcp
    ? await getMcpServiceAccountCredentials(app, manifest.name)
    : await getOAuthServiceAccountCredentials(app, manifest.name);
  return {
    provider: manifest.name,
    displayName: manifest.displayName,
    userOAuth: !serviceAccountOnly(manifest),
    tools: serviceAccount.tools ?? [],
    readOnlyTools: manifest.mcp?.trustReadOnlyHints === true,
    operations: serviceAccount.operations ?? [],
    connected: Boolean(credentials),
    ...(credentials
      ? { connectedAt: new Date(credentials.connectedAtMs).toISOString() }
      : undefined),
    ...(credentials?.connectedBy
      ? { connectedBy: credentials.connectedBy }
      : undefined),
  };
}

export async function startServiceAccountSignIn(
  app: Pick<AppContext, "config" | "state">,
  input: {
    plugin: PluginDefinition;
    redirectUrl: string;
    startedBy?: string;
  },
): Promise<{ authorizationUrl: URL }> {
  return input.plugin.manifest.mcp
    ? await startMcpServiceAccountSignIn(app, input)
    : await startOAuthServiceAccountSignIn(app, input);
}

export async function finishServiceAccountSignIn(
  app: Pick<AppContext, "config" | "state">,
  input: {
    callback: URLSearchParams;
    connectedBy?: string;
    plugin: PluginDefinition;
  },
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!input.plugin.manifest.mcp) {
    return await finishOAuthServiceAccountSignIn(app, input);
  }
  const result = await finishMcpServiceAccountSignIn(app, input);
  return result.ok ? { ok: true } : result;
}

export async function disconnectServiceAccount(
  app: Pick<AppContext, "config" | "state">,
  plugin: PluginDefinition,
): Promise<void> {
  await (plugin.manifest.mcp
    ? deleteMcpServiceAccountCredentials(app, plugin.manifest.name)
    : deleteOAuthServiceAccountCredentials(app, plugin.manifest.name));
}
