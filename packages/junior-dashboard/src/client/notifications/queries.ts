import {
  notificationSettingsSchema,
  testNotificationResponseSchema,
} from "@sentry/junior/api/schema";
import { queryOptions, type QueryClient } from "@tanstack/react-query";

import { fetchDashboardJson, post } from "../http";
import { subscribeThisDevice } from "./push";

export const NOTIFICATIONS_PATH = "/api/notifications";

export const PUSH_NOTIFICATIONS_ANCHOR = "push-notifications";

export const PUSH_NOTIFICATIONS_SETTINGS_PATH = `/settings#${PUSH_NOTIFICATIONS_ANCHOR}`;

export const pushDeviceQueryKey = [
  "dashboard",
  "notifications",
  "device",
] as const;

export const notificationSettingsQuery = queryOptions({
  queryKey: ["dashboard", "notifications"] as const,
  queryFn: ({ signal }) =>
    fetchDashboardJson(notificationSettingsSchema, NOTIFICATIONS_PATH, signal),
});

export async function turnOnThisDevice(
  queryClient: QueryClient,
  publicKey: string,
) {
  const subscription = await subscribeThisDevice(publicKey);
  const settings = await post(
    notificationSettingsSchema,
    `${NOTIFICATIONS_PATH}/subscriptions`,
    subscription,
  );
  queryClient.setQueryData(notificationSettingsQuery.queryKey, settings);
  void queryClient.invalidateQueries({ queryKey: pushDeviceQueryKey });
  return settings;
}

export function sendTestNotification() {
  return post(testNotificationResponseSchema, `${NOTIFICATIONS_PATH}/test`, {});
}
