/**
 * Dashboard route that sends a signed-in person to an artifact host. It is
 * outside `/api/`, so a signed-out browser goes to sign-in, not a JSON 401.
 */
export const ARTIFACT_OPEN_PATH = "/_junior/artifacts/open";

/** Return the dashboard path that signs the viewer in to an artifact page. */
export function artifactOpenPath(host: string, next: string): string {
  return `${ARTIFACT_OPEN_PATH}?${new URLSearchParams({ host, next })}`;
}
