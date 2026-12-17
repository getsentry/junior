import type { OAuthBearerCredentials } from "../types";

export const HOST_MANAGED_CREDENTIAL_PLACEHOLDER = "host_managed_credential";

export function resolveAuthTokenPlaceholder(
  credentials: OAuthBearerCredentials,
): string {
  return (
    credentials.authTokenPlaceholder?.trim() ||
    HOST_MANAGED_CREDENTIAL_PLACEHOLDER
  );
}
