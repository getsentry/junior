import { useEffect, useState } from "react";
import { DASHBOARD_BUILD_HEADER } from "../dashboard-version";

declare global {
  interface Window {
    /** The client build that the page shell loaded. */
    __JUNIOR_DASHBOARD_BUILD__?: string;
  }
}

const DASHBOARD_BUILD_EVENT = "junior:dashboard-build";

/** What a tab whose bundle is older than the server tells the viewer. */
export const DASHBOARD_BUILD_DRIFT_MESSAGE =
  "The dashboard changed. Refresh to load the latest version.";

/** Read the client build that one dashboard response reports. */
export function dashboardServerBuild(response: Response): string | undefined {
  return response.headers.get(DASHBOARD_BUILD_HEADER)?.trim() || undefined;
}

/** Publish the client build reported by one dashboard response. */
export function recordDashboardServerBuild(response: Response): void {
  const build = dashboardServerBuild(response);
  if (!build || typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<string>(DASHBOARD_BUILD_EVENT, { detail: build }),
  );
}

/** Return the newest client build reported by the dashboard server. */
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

// The build that this tab last reloaded to reach. A tab that still fails on
// that build stops, so a broken file does not reload it forever.
const RELOADED_FOR_BUILD_KEY = "junior:dashboard:reloaded-for-build";

/**
 * Reload once to load the server's newer bundle. A deploy removes the files
 * of the old bundle, so this tab's lazy files can fail to load. Returns false
 * when the builds match, or this tab already reloaded for that build.
 */
export function reloadForNewDashboardBuild(serverBuild?: string): boolean {
  if (!serverBuild || !dashboardBuildDrift(serverBuild)) return false;
  try {
    if (sessionStorage.getItem(RELOADED_FOR_BUILD_KEY) === serverBuild) {
      return false;
    }
    sessionStorage.setItem(RELOADED_FOR_BUILD_KEY, serverBuild);
  } catch {
    // Without storage, the tab cannot tell a second reload from the first.
    return false;
  }
  window.location.reload();
  return true;
}

/** Report whether the server serves a different client build than this page. */
export function dashboardBuildDrift(serverBuild?: string): boolean {
  const pageBuild =
    typeof window === "undefined"
      ? undefined
      : window.__JUNIOR_DASHBOARD_BUILD__;
  return Boolean(serverBuild && pageBuild && serverBuild !== pageBuild);
}
