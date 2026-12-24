import { queryOptions } from "@tanstack/react-query";
import { threadLiveActivitySchema } from "@sentry/junior/api/schema";

import { fetchDashboardJson } from "../http";
import { LiveActivityCheckbox } from "./LiveActivityCheckbox";

export function ThreadLiveActivity(props: { threadId: string }) {
  const path = `/api/threads/${encodeURIComponent(props.threadId)}/live-activity`;
  return (
    <LiveActivityCheckbox
      body={(enabled) => ({ enabled })}
      checked={(value) => value.enabled || value.pinned}
      disabledNote={(value) =>
        value.pinned ? "Settings shows pinned threads." : undefined
      }
      id="thread-live-activity"
      label="Show in a Live Activity on iOS"
      path={path}
      query={queryOptions({
        queryKey: ["dashboard", "live-activity", path],
        queryFn: ({ signal }) =>
          fetchDashboardJson(threadLiveActivitySchema, path, signal),
      })}
      schema={threadLiveActivitySchema}
    />
  );
}
