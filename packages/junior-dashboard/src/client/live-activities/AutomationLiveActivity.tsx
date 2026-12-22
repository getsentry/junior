import { queryOptions } from "@tanstack/react-query";
import { automationLiveActivitySchema } from "@sentry/junior/api/schema";

import { fetchDashboardJson } from "../http";
import { LiveActivityCheckbox } from "./LiveActivityCheckbox";

export function AutomationLiveActivity(props: { automationId: string }) {
  const path = `/api/automations/${encodeURIComponent(props.automationId)}/live-activity`;
  return (
    <LiveActivityCheckbox
      body={(enabled) => ({ enabled })}
      checked={(value) => value.enabled}
      className="mt-3"
      id="automation-live-activity"
      label="Show each run in a Live Activity on iOS"
      path={path}
      query={queryOptions({
        queryKey: ["dashboard", "live-activity", path],
        queryFn: ({ signal }) =>
          fetchDashboardJson(automationLiveActivitySchema, path, signal),
      })}
      schema={automationLiveActivitySchema}
    />
  );
}
