import type { AppContext } from "@/app/context-types";

interface VercelSandboxCredentials {
  teamId: string;
  projectId: string;
  token: string;
}

/**
 * Resolve explicit Vercel Sandbox credentials, or return undefined to let
 * the SDK read ambient Vercel auth from its own environment detection.
 */
export function getVercelSandboxCredentials(
  app: Pick<AppContext, "config">,
): VercelSandboxCredentials | undefined {
  const { token, teamId, projectId } = app.config.sandbox.vercel;

  if (token && teamId && projectId) {
    return { token, teamId, projectId };
  }

  // Let the SDK read ambient auth itself unless we're intentionally using the
  // documented explicit token/team/project fallback.
  return undefined;
}
