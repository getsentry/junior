import os from "node:os";
import path from "node:path";
import type { AppContext } from "@/app/context-types";

// Module overview: local settings of the Docker sandbox provider, from the
// sandbox config group.

/** Label on every container, network, and image that this provider owns. */
export const DOCKER_SANDBOX_LABEL = "dev.junior.sandbox";

/**
 * Directory for machine-wide provider files, such as the egress CA key.
 * `JUNIOR_DOCKER_SANDBOX_DIR` overrides the default.
 */
export function dockerSandboxDir(app: Pick<AppContext, "config">): string {
  const configured = app.config.sandbox.docker.dir;
  if (configured) return configured;
  return path.join(os.homedir(), ".cache", "junior", "docker-sandbox");
}

/**
 * Optional PEM file with more CA certificates for each sandbox to trust.
 *
 * Use this when the Docker host itself sits behind a TLS proxy, such as the
 * network proxy of a Vercel Sandbox. Without it, sandbox containers cannot
 * verify the certificates that this proxy shows.
 */
export function dockerSandboxExtraCaFile(
  app: Pick<AppContext, "config">,
): string | undefined {
  return app.config.sandbox.docker.extraCaCertsFile;
}
