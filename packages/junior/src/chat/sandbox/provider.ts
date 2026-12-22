import type { AppContext } from "@/app/context-types";
import { createDockerSandboxProvider } from "@/chat/sandbox/docker/provider";
import {
  createVercelSandboxProvider,
  vercelSandboxSdk,
} from "@/chat/sandbox/vercel/provider";
import type { SandboxProvider } from "@/chat/sandbox/provider-types";

export type SandboxProviderServices = Pick<
  AppContext,
  "catalog" | "config" | "plugins" | "sql" | "state"
>;

export function createSandboxProvider(
  app: SandboxProviderServices,
): SandboxProvider {
  return app.config.sandbox.provider === "docker"
    ? createDockerSandboxProvider(app)
    : createVercelSandboxProvider(app, vercelSandboxSdk);
}
