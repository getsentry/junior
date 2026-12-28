import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { createDockerSandboxProvider } from "@/chat/sandbox/docker/provider";
import {
  createVercelSandboxProvider,
  vercelSandboxSdk,
} from "@/chat/sandbox/vercel/provider";
import type { SandboxProvider } from "@/chat/sandbox/provider-types";

export type SandboxProviderServices = Pick<
  BaseContext,
  "config" | "sql" | "state"
> &
  Pick<PluginsContext, "plugins" | "catalog">;

export function createSandboxProvider(
  app: SandboxProviderServices,
): SandboxProvider {
  return app.config.sandbox.provider === "docker"
    ? createDockerSandboxProvider(app)
    : createVercelSandboxProvider(app, vercelSandboxSdk);
}
