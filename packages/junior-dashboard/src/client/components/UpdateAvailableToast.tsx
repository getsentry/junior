import { useEffect } from "react";

import { dashboardBuildDrift } from "../dashboard-version";
import { useToastManager } from "./ui/toast";

/**
 * Offer a refresh when the server serves a newer client build. The toast
 * stays until the viewer refreshes or closes it, and a later build offers it
 * again.
 */
export function UpdateAvailableToast(props: {
  serverBuild?: string | undefined;
}) {
  const { add, close } = useToastManager();
  const build = dashboardBuildDrift(props.serverBuild)
    ? props.serverBuild
    : undefined;

  useEffect(() => {
    if (!build) return;
    // One id per build, so the next build's toast never reuses one that is
    // still animating out.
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
