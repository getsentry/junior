import type { BaseContext } from "@/base-context";

export function getSandboxResources(
  app: Pick<BaseContext, "config">,
  workspace?: {
    vcpus: number | null;
  },
): { vcpus: number } | undefined {
  if (workspace?.vcpus) return { vcpus: workspace.vcpus };
  const { vcpus } = app.config.sandbox;
  return vcpus === undefined ? undefined : { vcpus };
}
