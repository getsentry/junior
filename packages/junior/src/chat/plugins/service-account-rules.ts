import type { PluginManifest } from "@/chat/plugins/types";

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
