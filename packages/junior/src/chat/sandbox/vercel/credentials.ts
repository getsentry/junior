import type { AppContext } from "@/app/context-types";

interface VercelSandboxCredentials {
  teamId: string;
  projectId: string;
  token: string;
}

export function getVercelSandboxCredentials(
  app: Pick<AppContext, "config">,
): VercelSandboxCredentials | undefined {
  const { token, teamId, projectId } = app.config.sandbox.vercel;

  if (token && teamId && projectId) {
    return { token, teamId, projectId };
  }

  return undefined;
}
