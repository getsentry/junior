import type { AppContext } from "@/app/context-types";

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
