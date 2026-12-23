import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { AppContext } from "@/app/context-types";
import { serviceAccountOnly } from "@/chat/credentials/service-account";
import type { PluginDefinition } from "@/chat/plugins/types";
import { getMcpStoredOAuthCredentials } from "./auth-store";
import {
  createMcpServiceAccountClientProvider,
  getMcpServiceAccountCredentials,
} from "./service-account";

export async function chooseMcpServiceAccount(
  app: Pick<AppContext, "config" | "sql" | "state">,
  plugin: PluginDefinition,
  actorId: string | undefined,
): Promise<OAuthClientProvider | undefined> {
  const provider = plugin.manifest.name;
  if (!plugin.manifest.accounts?.serviceAccount) {
    return undefined;
  }
  if (
    !serviceAccountOnly(plugin.manifest) &&
    actorId &&
    (await getMcpStoredOAuthCredentials(app, actorId, provider))?.tokens
  ) {
    return undefined;
  }
  const credentials = await getMcpServiceAccountCredentials(app, provider);
  return credentials
    ? createMcpServiceAccountClientProvider(app, provider, credentials)
    : undefined;
}
