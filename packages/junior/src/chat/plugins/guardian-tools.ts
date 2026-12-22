import type { PluginRegistration } from "@sentry/junior-plugin-api";

export function unlistedGuardianTools(
  registrations: readonly PluginRegistration[],
  provider: string,
  listed: readonly string[],
): string[] {
  const names = new Set(listed);
  const plugin = registrations.find(
    (candidate) => candidate.manifest.name === provider,
  );
  return Object.keys(plugin?.hooks?.guardian?.tools ?? {}).filter(
    (tool) => !names.has(tool),
  );
}
