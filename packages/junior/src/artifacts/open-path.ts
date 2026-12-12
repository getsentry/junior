/**
 * Dashboard route that sends a signed-in person to an artifact host. It is
 * outside `/api/`, so a signed-out browser goes to sign-in, not a JSON 401.
 */
export const ARTIFACT_OPEN_PATH = "/_junior/artifacts/open";

/** Return the dashboard path that signs the viewer in to an artifact page. */
export function artifactOpenPath(host: string, next: string): string {
  return `${ARTIFACT_OPEN_PATH}?${new URLSearchParams({ host, next })}`;
}

/**
 * Message that an artifact host's frame posts to the dashboard when the
 * browser drops the host's session cookie, so the frame cannot sign in.
 */
export const ARTIFACT_SIGN_IN_BLOCKED_MESSAGE =
  "junior-preview:sign-in-blocked";
