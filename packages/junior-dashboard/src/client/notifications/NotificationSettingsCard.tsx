import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  isWithinNotificationSchedule,
  notificationSettingsSchema,
  type NotificationSchedule,
  type NotificationSettings,
} from "@sentry/junior/api/schema";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import { Button } from "../components/ui/button";
import { StableLabel } from "../components/ui/stable-label";
import { Checkbox } from "../components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "../components/ui/field";
import { Input } from "../components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "../components/ui/toggle-group";
import { InlineError } from "../components/InlineError";
import { AnchorHeading } from "../components/layout/AnchorHeading";
import { Card } from "../components/layout/Card";
import { NativeSelect } from "../components/ui/native-select";
import { Skeleton } from "../components/ui/skeleton";
import { del, put } from "../http";
import {
  currentPushSubscription,
  pushSupport,
  registerDashboardServiceWorker,
  unsubscribeThisDevice,
} from "./push";
import {
  NOTIFICATIONS_PATH,
  notificationSettingsQuery,
  PUSH_NOTIFICATIONS_ANCHOR,
  pushDeviceQueryKey,
  sendTestNotification,
  turnOnThisDevice,
} from "./queries";
import { getDashboardAgentName } from "../agentName";
import { PushDeviceList } from "./PushDeviceList";

const notificationSettingsQueryKey = notificationSettingsQuery.queryKey;

const WEEKDAYS = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [0, "Sun"],
] as const;

const TIMEZONE_SOURCE_LABEL: Record<
  Exclude<NotificationSettings["timezoneSource"], "manual">,
  string
> = {
  default: "app default",
  saved: "from your profile",
  slack: "from Slack",
};

function timezoneOptions(): string[] {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return [];
  }
}

export function NotificationSettingsCard() {
  const settingsQuery = useQuery(notificationSettingsQuery);

  return (
    <Card className="mt-6 mb-0" padding="md" variant="raised">
      <AnchorHeading
        anchor={PUSH_NOTIFICATIONS_ANCHOR}
        className="m-0 text-lg font-bold"
        title="Push notifications"
      />
      <p className="mt-2 mb-0 text-sm text-dashboard-text-muted">
        Get a notification when {getDashboardAgentName()} needs you, such as to
        answer a question or review a pull request.
      </p>
      {settingsQuery.isPending ? (
        <NotificationSettingsSkeleton />
      ) : settingsQuery.isError ? (
        <InlineError className="mt-5">
          Could not load notification settings. Reload the page to try again.
        </InlineError>
      ) : (
        <>
          <DeviceSection settings={settingsQuery.data} />
          <PushDeviceList devices={settingsQuery.data.devices} />
          <ScheduleForm settings={settingsQuery.data} />
        </>
      )}
    </Card>
  );
}

function NotificationSettingsSkeleton() {
  return (
    <div
      aria-label="Loading notification settings"
      className="mt-5 grid gap-3"
      role="status"
    >
      <Skeleton className="h-10 w-48" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

function DeviceSection({ settings }: { settings: NotificationSettings }) {
  const queryClient = useQueryClient();
  const support = useMemo(() => pushSupport(), []);
  const deviceQuery = useQuery({
    enabled: support === "supported",
    queryKey: pushDeviceQueryKey,
    queryFn: async () => (await currentPushSubscription())?.endpoint ?? null,
  });
  const canEnable = support === "supported" && Boolean(settings.publicKey);
  useEffect(() => {
    if (canEnable)
      void registerDashboardServiceWorker()?.catch(() => undefined);
  }, [canEnable]);
  const saveSettings = (next: NotificationSettings) =>
    queryClient.setQueryData(notificationSettingsQueryKey, next);

  const enable = useMutation({
    mutationFn: (publicKey: string) => turnOnThisDevice(queryClient, publicKey),
  });
  const disable = useMutation({
    mutationFn: async () => {
      const endpoint = await unsubscribeThisDevice();
      return endpoint
        ? await del(
            notificationSettingsSchema,
            `${NOTIFICATIONS_PATH}/subscriptions`,
            { endpoint },
          )
        : undefined;
    },
    onSuccess: (next) => {
      if (next) saveSettings(next);
      void queryClient.invalidateQueries({
        exact: true,
        queryKey: pushDeviceQueryKey,
      });
    },
  });
  const test = useMutation({ mutationFn: sendTestNotification });

  if (!settings.publicKey) {
    return (
      <p className="mt-5 mb-0 text-sm text-dashboard-text-muted">
        Push notifications are not set up for this app. Ask an admin to add Web
        Push keys.
      </p>
    );
  }
  if (support === "needs-install") {
    return (
      <p className="mt-5 mb-0 text-sm text-dashboard-text-muted">
        On iPhone and iPad, add {getDashboardAgentName()} to your Home Screen
        first. Tap Share, then Add to Home Screen. Open{" "}
        {getDashboardAgentName()} from the Home Screen and come back to this
        page.
      </p>
    );
  }
  if (support === "unsupported") {
    return (
      <p className="mt-5 mb-0 text-sm text-dashboard-text-muted">
        This browser cannot receive notifications.
      </p>
    );
  }
  const permissionDenied =
    typeof Notification !== "undefined" && Notification.permission === "denied";
  const subscribed = settings.devices.some(
    ({ endpoint }) => endpoint !== undefined && endpoint === deviceQuery.data,
  );
  const publicKey = settings.publicKey;
  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center gap-3">
        {subscribed ? (
          <>
            <Button
              variant="outline"
              disabled={disable.isPending}
              onClick={() => disable.mutate()}
              type="button"
            >
              <StableLabel labels={["Turning off…", "Turn off on this device"]}>
                {disable.isPending ? "Turning off…" : "Turn off on this device"}
              </StableLabel>
            </Button>
            <Button
              variant="outline"
              disabled={test.isPending}
              onClick={() => test.mutate()}
              type="button"
            >
              <StableLabel labels={["Sending…", "Send a test"]}>
                {test.isPending ? "Sending…" : "Send a test"}
              </StableLabel>
            </Button>
          </>
        ) : (
          <Button
            disabled={
              enable.isPending || deviceQuery.isPending || permissionDenied
            }
            onClick={() => enable.mutate(publicKey)}
            type="button"
            variant="default"
          >
            <StableLabel labels={["Turning on…", "Turn on for this device"]}>
              {enable.isPending ? "Turning on…" : "Turn on for this device"}
            </StableLabel>
          </Button>
        )}
      </div>
      {permissionDenied ? (
        <p className="mt-3 mb-0 text-sm text-dashboard-text-muted">
          This browser blocks notifications from {getDashboardAgentName()}.
          Allow them in the browser settings.
        </p>
      ) : null}
      {test.isSuccess ? (
        <p className="mt-2 mb-0 text-sm text-emerald-300">
          {test.data.delivered > 0
            ? "Test sent."
            : "No device got the test. Turn notifications off and on again."}
        </p>
      ) : null}
      {enable.isError || disable.isError || test.isError ? (
        <InlineError className="mt-2">
          Could not change notifications on this device. Try again.
        </InlineError>
      ) : null}
    </div>
  );
}

function ScheduleForm({ settings }: { settings: NotificationSettings }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<NotificationSchedule>(settings.schedule);
  useEffect(() => setDraft(settings.schedule), [settings.schedule]);
  const zones = useMemo(() => timezoneOptions(), []);
  const save = useMutation({
    mutationFn: (schedule: NotificationSchedule) =>
      put(
        notificationSettingsSchema,
        `${NOTIFICATIONS_PATH}/schedule`,
        schedule,
      ),
    onSuccess: (next) =>
      queryClient.setQueryData(notificationSettingsQueryKey, next),
  });
  const update = (patch: Partial<NotificationSchedule>) => {
    setDraft((current) => ({ ...current, ...patch }));
    if (save.isSuccess || save.isError) save.reset();
  };
  const changed = JSON.stringify(draft) !== JSON.stringify(settings.schedule);
  const valid =
    draft.start !== draft.end &&
    (!draft.workingHoursOnly || draft.days.length > 0);
  const timezone = draft.timezone ?? settings.timezone;
  const followSlack = draft.followSlack !== false;
  const followingSlack = followSlack && settings.slackPausedNow !== undefined;
  const openNow = followingSlack
    ? !settings.slackPausedNow
    : isWithinNotificationSchedule(draft, timezone, Date.now());

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (changed && valid) save.mutate(draft);
  }

  return (
    <form
      className="mt-6 border-t border-dashboard-border pt-5"
      onSubmit={submit}
    >
      <Field orientation="horizontal">
        <Checkbox
          checked={draft.pushReplies !== false}
          id="notification-push-replies"
          onCheckedChange={(checked) => update({ pushReplies: checked })}
        />
        <FieldLabel className="font-normal" htmlFor="notification-push-replies">
          Also notify me when {getDashboardAgentName()} replies to a thread I
          started here
        </FieldLabel>
      </Field>
      <h3 className="mt-6 mb-0 text-base font-bold">Working hours</h3>
      <Field className="mt-4" orientation="horizontal">
        <Checkbox
          checked={followSlack}
          id="notification-follow-slack"
          onCheckedChange={(checked) => update({ followSlack: checked })}
        />
        <FieldLabel className="font-normal" htmlFor="notification-follow-slack">
          Follow my Slack notification schedule
        </FieldLabel>
      </Field>
      {followSlack ? (
        <p className="mt-2 mb-0 text-sm text-dashboard-text-muted">
          {settings.slackPausedNow === undefined
            ? `${getDashboardAgentName()} cannot read your Slack notification schedule, so it uses the hours below.`
            : `${getDashboardAgentName()} pauses notifications when Slack does. It uses the hours below only when it cannot read Slack.`}
        </p>
      ) : null}
      <Field className="mt-4" orientation="horizontal">
        <Checkbox
          checked={draft.workingHoursOnly}
          id="notification-working-hours-only"
          onCheckedChange={(checked) => update({ workingHoursOnly: checked })}
        />
        <FieldLabel
          className="font-normal"
          htmlFor="notification-working-hours-only"
        >
          Only notify me during working hours
        </FieldLabel>
      </Field>
      <FieldSet
        className="mt-4 gap-0 disabled:opacity-60"
        disabled={!draft.workingHoursOnly}
      >
        <FieldLegend variant="label">Days</FieldLegend>
        <ToggleGroup
          aria-label="Working days"
          className="flex-wrap gap-2"
          multiple
          onValueChange={(values) =>
            update({ days: values.map(Number).sort((a, b) => a - b) })
          }
          value={draft.days.map(String)}
        >
          {WEEKDAYS.map(([day, label]) => (
            <ToggleGroupItem
              className="min-h-11 min-w-12 lg:min-h-9"
              key={day}
              value={String(day)}
              variant="pill"
            >
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:max-w-sm">
          <Field>
            <FieldLabel htmlFor="notification-start">Start</FieldLabel>
            <Input
              id="notification-start"
              onChange={(event) => update({ start: event.target.value })}
              required
              step={900}
              type="time"
              value={draft.start}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="notification-end">End</FieldLabel>
            <Input
              id="notification-end"
              onChange={(event) => update({ end: event.target.value })}
              required
              step={900}
              type="time"
              value={draft.end}
            />
          </Field>
        </div>
      </FieldSet>
      <Field className="mt-4 sm:max-w-sm">
        <FieldLabel htmlFor="notification-timezone">Timezone</FieldLabel>
        <NativeSelect
          id="notification-timezone"
          onChange={(event) =>
            update({ timezone: event.target.value || undefined })
          }
          value={draft.timezone ?? ""}
        >
          <option value="">
            {settings.timezoneSource === "manual"
              ? "Automatic"
              : `Automatic: ${settings.timezone} (${TIMEZONE_SOURCE_LABEL[settings.timezoneSource]})`}
          </option>
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </NativeSelect>
        <FieldDescription>
          Automatic uses your Slack timezone when {getDashboardAgentName()} can
          read it.
        </FieldDescription>
      </Field>
      <p className="mt-4 mb-0 text-sm text-dashboard-text-muted">
        {openNow
          ? "Notifications are on right now."
          : "Notifications are paused right now. Replies still show here."}
      </p>
      <div className="mt-5 flex items-center gap-3">
        <Button
          variant="outline"
          disabled={!changed || !valid || save.isPending}
          type="submit"
        >
          <StableLabel labels={["Saving…", "Save"]}>
            {save.isPending ? "Saving…" : "Save"}
          </StableLabel>
        </Button>
        {save.isSuccess ? (
          <p className="m-0 text-sm text-emerald-300">Saved.</p>
        ) : null}
        {save.isError ? (
          <InlineError>
            Could not save your notification settings. Try again.
          </InlineError>
        ) : null}
      </div>
    </form>
  );
}
