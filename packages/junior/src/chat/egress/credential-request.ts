import {
  HOST_MANAGED_CREDENTIAL_PLACEHOLDER,
  resolveAuthTokenPlaceholder,
} from "@/chat/plugins/auth/auth-token-placeholder";
import type { PluginManifest } from "@/chat/plugins/types";
import { workloadIdentityHeader } from "@/chat/plugins/workload-identity-manifest";

export type SandboxCredentialRequest =
  | "placeholder"
  | "carried"
  | "browser"
  | "none";

const CREDENTIAL_HEADERS = ["authorization", "cookie"];

const BROWSER_HEADER = "sec-fetch-site";

function placeholders(manifest: PluginManifest): string[] {
  const credentials = manifest.credentials;
  return [
    HOST_MANAGED_CREDENTIAL_PLACEHOLDER,
    ...(credentials?.type === "oauth-bearer"
      ? [resolveAuthTokenPlaceholder(credentials)]
      : []),
  ];
}

function credentialHeaders(manifest: PluginManifest): Set<string> {
  const credentials = manifest.credentials;
  return new Set(
    [
      ...CREDENTIAL_HEADERS,
      ...Object.keys(manifest.apiHeaders ?? {}),
      ...(credentials?.type === "oauth-bearer"
        ? Object.keys(credentials.apiHeaders ?? {})
        : []),
      ...(credentials?.type === "workload-identity"
        ? [workloadIdentityHeader(credentials)]
        : []),
    ].map((name) => name.toLowerCase()),
  );
}

function decodedBasicAuth(value: string): string | undefined {
  const match = /^basic\s+(\S+)$/i.exec(value.trim());
  if (!match?.[1]) {
    return undefined;
  }
  return Buffer.from(match[1], "base64").toString("utf8");
}

function hasPlaceholder(value: string, markers: string[]): boolean {
  const decoded = decodedBasicAuth(value);
  return markers.some(
    (marker) =>
      value.includes(marker) ||
      (decoded !== undefined && decoded.includes(marker)),
  );
}

export function classifySandboxCredentialRequest(
  manifest: PluginManifest,
  headers: Headers,
): SandboxCredentialRequest {
  if (headers.has(BROWSER_HEADER)) {
    return "browser";
  }
  const markers = placeholders(manifest);
  const names = credentialHeaders(manifest);
  let sawPlaceholder = false;
  for (const [key, value] of headers) {
    if (hasPlaceholder(value, markers)) {
      sawPlaceholder = true;
    } else if (names.has(key) && value.trim()) {
      return "carried";
    }
  }
  return sawPlaceholder ? "placeholder" : "none";
}

export function sandboxRequestGetsCredential(
  manifest: PluginManifest,
  request: SandboxCredentialRequest,
): boolean {
  return (
    request === "placeholder" ||
    (request === "none" && manifest.toolsSendNoCredential === true)
  );
}
