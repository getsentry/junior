import type { PluginManifest } from "@/chat/plugins/types";

export interface GuardianDestinationFact {
  plugin: string;
  text: string;
}

export function guardianPluginFacts(
  manifests: readonly PluginManifest[],
): GuardianDestinationFact[] {
  return manifests.flatMap((manifest) => {
    const facts: GuardianDestinationFact[] = [];
    if (manifest.reviewContext) {
      facts.push({ plugin: manifest.name, text: manifest.reviewContext });
    }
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
