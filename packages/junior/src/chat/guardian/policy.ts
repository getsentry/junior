/**
 * The installed plugins' facts about their destinations, which the agent
 * Guardian reads with each action (`agent/render.ts`).
 */
import type { PluginManifest } from "@/chat/plugins/types";

/** One plugin's install-configured fact about its destinations. */
export interface GuardianDestinationFact {
  plugin: string;
  text: string;
}

/**
 * Destination facts for each plugin: its install-configured review context,
 * and the domains that get its Sandbox credential. Without the credential
 * fact, Guardian reads a command that sends the placeholder env var to the
 * plugin's own service as a leaked secret.
 */
export function guardianPluginFacts(
  manifests: readonly PluginManifest[],
): GuardianDestinationFact[] {
  return manifests.flatMap((manifest) => {
    const facts: GuardianDestinationFact[] = [];
    if (manifest.reviewContext) {
      facts.push({ plugin: manifest.name, text: manifest.reviewContext });
    }
    // Only token credentials put a placeholder env var in the Sandbox.
    const credentials = manifest.credentials;
    if (credentials?.type === "oauth-bearer" && credentials.authTokenEnv) {
      const domains = credentials.domains
        .map((domain) => `\`${domain}\``)
        .join(", ");
      facts.push({
        plugin: manifest.name,
        text: `\`$${credentials.authTokenEnv}\` in the Sandbox holds a placeholder. The runtime adds the real credential only to Sandbox requests to ${domains}, so sending this variable to them does not expose a secret.`,
      });
    }
    return facts;
  });
}
