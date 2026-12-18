import { queryOptions } from "@tanstack/react-query";
import { liveActivitySettingsSchema } from "@sentry/junior/api/schema";

import { fetchDashboardJson } from "../http";
import { SettingFrame } from "../pages/settings/SettingFrame";
import { LiveActivityCheckbox } from "./LiveActivityCheckbox";

const SETTINGS_PATH = "/api/live-activities/settings";

const settingsQuery = queryOptions({
  queryKey: ["dashboard", "live-activity", SETTINGS_PATH],
  queryFn: ({ signal }) =>
    fetchDashboardJson(liveActivitySettingsSchema, SETTINGS_PATH, signal),
});

export function LiveActivitySettingsCard() {
  return (
    <SettingFrame anchor="live-activities" title="Live Activities">
      <p className="mt-2 mb-0 text-sm text-dashboard-text-muted">
        The iOS app shows a thread's work on the Lock Screen while it runs. Turn
        it on for one thread in its details, or for an automation on its page.
      </p>
      <LiveActivityCheckbox
        body={(pinnedThreads) => ({ pinnedThreads })}
        checked={(value) => value.pinnedThreads}
        className="mt-4"
        id="live-activity-pinned-threads"
        label="Show pinned threads"
        path={SETTINGS_PATH}
        query={settingsQuery}
        schema={liveActivitySettingsSchema}
      />
    </SettingFrame>
  );
}
