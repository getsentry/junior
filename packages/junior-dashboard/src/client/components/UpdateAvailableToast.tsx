import { useEffect } from "react";

import { dashboardBuildDrift } from "../dashboard-version";
import { useToastManager } from "./ui/toast";

export function UpdateAvailableToast(props: {
  serverBuild?: string | undefined;
}) {
  const { add, close } = useToastManager();
  const build = dashboardBuildDrift(props.serverBuild)
    ? props.serverBuild
    : undefined;

  useEffect(() => {
    if (!build) return;
    const id = add({
      actionProps: {
        children: "Refresh",
        onClick: () => window.location.reload(),
      },
      id: `dashboard-update:${build}`,
      timeout: 0,
      title: "New version available",
      type: "info",
    });
    return () => close(id);
  }, [add, build, close]);

  return null;
}
