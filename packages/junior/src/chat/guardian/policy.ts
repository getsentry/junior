/**
 * The installed plugins' facts about their destinations, which the agent
 * Guardian reads with each action (`agent/render.ts`).
 */
import type { PluginManifest } from "@/chat/plugins/types";
import {
  sandboxCredentialDomains,
  sandboxPlaceholderEnvVars,
} from "@/chat/sandbox/egress/credential-request";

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
    const envVars = sandboxPlaceholderEnvVars(manifest);
    const domains = sandboxCredentialDomains(manifest);
    if (envVars.length > 0 && domains.length > 0) {
      const one = envVars.length === 1;
      const names = envVars.map((name) => `\`$${name}\``).join(", ");
      const hosts = domains.map((domain) => `\`${domain}\``).join(", ");
      facts.push({
        plugin: manifest.name,
        text: `${names} in the Sandbox ${one ? "holds a placeholder" : "hold placeholders"}. The runtime adds the real credential only to Sandbox requests to ${hosts}, so sending ${one ? "this variable" : "these variables"} to them does not expose a secret.`,
      });
    }
    return facts;
  });
}
