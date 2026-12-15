import os from "node:os";
import path from "node:path";
import type { AppContext } from "@/app/context-types";

export const DOCKER_SANDBOX_LABEL = "dev.junior.sandbox";

export function dockerSandboxDir(app: Pick<AppContext, "config">): string {
  const configured = app.config.sandbox.docker.dir;
  if (configured) return configured;
  return path.join(os.homedir(), ".cache", "junior", "docker-sandbox");
}

export function dockerSandboxExtraCaFile(
  app: Pick<AppContext, "config">,
): string | undefined {
  return app.config.sandbox.docker.extraCaCertsFile;
}
