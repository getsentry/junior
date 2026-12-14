import type { PluginManifest } from "@sentry/junior-plugin-api";
import type { ReviewRequest } from "@/chat/guardian/guardian";

type SandboxFacts = NonNullable<ReviewRequest["sandbox"]>;

export function credentialPlaceholders(
  manifests: readonly PluginManifest[],
): SandboxFacts["placeholders"] {
  return manifests.flatMap((manifest) => {
    const credentials = manifest.credentials;
    return credentials?.type === "oauth-bearer" && credentials.authTokenEnv
      ? [{ env: credentials.authTokenEnv, domains: [...credentials.domains] }]
      : [];
  });
}
