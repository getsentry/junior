import { useEffect, useState } from "react";
import { DASHBOARD_BUILD_HEADER } from "../dashboard-version";

declare global {
  interface Window {
    __JUNIOR_DASHBOARD_BUILD__?: string;
  }
}

const DASHBOARD_BUILD_EVENT = "junior:dashboard-build";

export const DASHBOARD_BUILD_DRIFT_MESSAGE =
  "The dashboard changed. Refresh to load the latest version.";

export function dashboardServerBuild(response: Response): string | undefined {
  return response.headers.get(DASHBOARD_BUILD_HEADER)?.trim() || undefined;
}

export function recordDashboardServerBuild(response: Response): void {
  const build = dashboardServerBuild(response);
  if (!build || typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<string>(DASHBOARD_BUILD_EVENT, { detail: build }),
  );
}

export function useDashboardServerBuild(): string | undefined {
  const [build, setBuild] = useState<string>();
  useEffect(() => {
    const update = (event: Event) => {
      setBuild((event as CustomEvent<string>).detail);
    };
    window.addEventListener(DASHBOARD_BUILD_EVENT, update);
    return () => window.removeEventListener(DASHBOARD_BUILD_EVENT, update);
  }, []);
  return build;
}

const RELOADED_FOR_BUILD_KEY = "junior:dashboard:reloaded-for-build";

export function reloadForNewDashboardBuild(serverBuild?: string): boolean {
  if (!serverBuild || !dashboardBuildDrift(serverBuild)) return false;
  try {
    if (sessionStorage.getItem(RELOADED_FOR_BUILD_KEY) === serverBuild) {
      return false;
    }
    sessionStorage.setItem(RELOADED_FOR_BUILD_KEY, serverBuild);
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

export function dashboardBuildDrift(serverBuild?: string): boolean {
  const pageBuild =
    typeof window === "undefined"
      ? undefined
      : window.__JUNIOR_DASHBOARD_BUILD__;
  return Boolean(serverBuild && pageBuild && serverBuild !== pageBuild);
}
