export const ARTIFACT_OPEN_PATH = "/_junior/artifacts/open";

export function artifactOpenPath(host: string, next: string): string {
  return `${ARTIFACT_OPEN_PATH}?${new URLSearchParams({ host, next })}`;
}

export const ARTIFACT_SIGN_IN_BLOCKED_MESSAGE =
  "junior-preview:sign-in-blocked";
