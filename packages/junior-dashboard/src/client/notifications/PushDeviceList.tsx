import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  notificationSettingsSchema,
  type PushDevice,
} from "@sentry/junior/api/schema";

import { Button } from "../components/ui/button";
import { InlineError } from "../components/InlineError";
import { del } from "../http";
import { formatRelativeTime } from "../time";
import { currentPushSubscription, pushSupport } from "./push";
import {
  NOTIFICATIONS_PATH,
  notificationSettingsQuery,
  pushDeviceQueryKey,
} from "./queries";

const BROWSER_BY_PUSH_HOST = [
  ["push.services.mozilla.com", "Firefox"],
  ["push.apple.com", "Safari"],
  ["notify.windows.com", "Edge"],
  ["fcm.googleapis.com", "Chrome"],
] as const;

function deviceName({ endpoint, kind, name }: PushDevice): string {
  if (kind === "apns") return name ?? "iOS app";
  const host = endpoint ? new URL(endpoint).hostname : "";
  return (
    BROWSER_BY_PUSH_HOST.find(
      ([suffix]) => host === suffix || host.endsWith(`.${suffix}`),
    )?.[1] ?? "Browser"
  );
}

export function PushDeviceList({ devices }: { devices: PushDevice[] }) {
  const queryClient = useQueryClient();
  const { data: thisEndpoint } = useQuery({
    enabled: pushSupport() === "supported",
    queryKey: pushDeviceQueryKey,
    queryFn: async () => (await currentPushSubscription())?.endpoint ?? null,
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      del(
        notificationSettingsSchema,
        `${NOTIFICATIONS_PATH}/devices/${encodeURIComponent(id)}`,
      ),
    onSuccess: (next) =>
      queryClient.setQueryData(notificationSettingsQuery.queryKey, next),
  });
  if (devices.length === 0) return null;

  return (
    <div className="mt-5">
      <h3 className="m-0 text-base font-bold" id="push-devices">
        Devices
      </h3>
      <ul
        aria-labelledby="push-devices"
        className="mt-2 mb-0 list-none divide-y divide-dashboard-border p-0"
      >
        {devices.map((device) => {
          const name = deviceName(device);
          return (
            <li
              className="flex min-h-14 items-center justify-between gap-3 py-2"
              key={device.id}
            >
              <div className="min-w-0 text-sm">
                <div>{name}</div>
                <div className="text-xs text-dashboard-text-muted">
                  Added {formatRelativeTime(device.addedAt)}
                </div>
              </div>
              {device.endpoint !== undefined &&
              device.endpoint === thisEndpoint ? (
                <span className="text-sm text-dashboard-text-muted">
                  This browser
                </span>
              ) : (
                <Button
                  aria-label={`Remove ${name}`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(device.id)}
                  type="button"
                  variant="destructive"
                >
                  Remove
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {remove.isError ? (
        <InlineError className="mt-2">
          Could not remove the device. Try again.
        </InlineError>
      ) : null}
    </div>
  );
}
