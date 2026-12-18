import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  LIVE_ACTIVITY_STALE_MINUTES,
  liveActivitySettingsSchema,
} from "@sentry/junior/api/schema";

import { InlineError } from "../components/InlineError";
import { Field, FieldLabel } from "../components/ui/field";
import { NativeSelect } from "../components/ui/native-select";
import { fetchDashboardJson, put } from "../http";
import { SettingFrame } from "../pages/settings/SettingFrame";
import { LiveActivityCheckbox } from "./LiveActivityCheckbox";

const SETTINGS_PATH = "/api/live-activities/settings";

const settingsQuery = queryOptions({
  queryKey: ["dashboard", "live-activity", SETTINGS_PATH],
  queryFn: ({ signal }) =>
    fetchDashboardJson(liveActivitySettingsSchema, SETTINGS_PATH, signal),
});

function minutesLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

function StaleMinutesSelect() {
  const queryClient = useQueryClient();
  const settings = useQuery(settingsQuery).data;
  const save = useMutation({
    mutationFn: (staleMinutes: number) =>
      put(liveActivitySettingsSchema, SETTINGS_PATH, { staleMinutes }),
    onSuccess: (saved) =>
      queryClient.setQueryData(settingsQuery.queryKey, saved),
  });
  const options = [
    ...new Set([
      ...LIVE_ACTIVITY_STALE_MINUTES,
      ...(settings ? [settings.staleMinutes] : []),
    ]),
  ].sort((a, b) => a - b);
  return (
    <Field className="mt-4 max-w-xs">
      <FieldLabel htmlFor="live-activity-stale-minutes">
        Show as stale with no update for
      </FieldLabel>
      <NativeSelect
        disabled={!settings || save.isPending}
        id="live-activity-stale-minutes"
        onChange={(event) => save.mutate(Number(event.currentTarget.value))}
        value={settings?.staleMinutes ?? ""}
      >
        {options.map((minutes) => (
          <option key={minutes} value={minutes}>
            {minutesLabel(minutes)}
          </option>
        ))}
      </NativeSelect>
      {save.isError ? (
        <InlineError>Could not save. Try again.</InlineError>
      ) : null}
    </Field>
  );
}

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
      <StaleMinutesSelect />
    </SettingFrame>
  );
}
