import { queryOptions } from "@tanstack/react-query";
import { liveActivitySettingsSchema } from "@sentry/junior/api/schema";

import { fetchDashboardJson } from "../http";

export const LIVE_ACTIVITY_SETTINGS_PATH = "/api/live-activities/settings";

export const liveActivitySettingsQuery = queryOptions({
  queryKey: ["dashboard", "live-activity", LIVE_ACTIVITY_SETTINGS_PATH],
  queryFn: ({ signal }) =>
    fetchDashboardJson(
      liveActivitySettingsSchema,
      LIVE_ACTIVITY_SETTINGS_PATH,
      signal,
    ),
});
