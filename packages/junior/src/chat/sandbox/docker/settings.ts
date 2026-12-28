import os from "node:os";
import path from "node:path";
import type { BaseContext } from "@/base-context";

export const DOCKER_SANDBOX_LABEL = "dev.junior.sandbox";

export function dockerSandboxDir(app: Pick<BaseContext, "config">): string {
  const configured = app.config.sandbox.docker.dir;
  if (configured) return configured;
  return path.join(os.homedir(), ".cache", "junior", "docker-sandbox");
}

export function dockerSandboxExtraCaFile(
  app: Pick<BaseContext, "config">,
): string | undefined {
  return app.config.sandbox.docker.extraCaCertsFile;
}
