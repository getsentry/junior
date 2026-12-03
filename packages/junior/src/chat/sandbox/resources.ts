import type { AppContext } from "@/app/context-types";

/**
 * Resolve sandbox sizing. A Workspace vCPU setting wins over the app setting,
 * which wins over `SANDBOX_VCPUS`.
 */
export function getSandboxResources(
  app: Pick<AppContext, "config">,
  workspace?: {
    vcpus: number | null;
  },
): { vcpus: number } | undefined {
  if (workspace?.vcpus) return { vcpus: workspace.vcpus };
  const { vcpus } = app.config.sandbox;
  return vcpus === undefined ? undefined : { vcpus };
}
