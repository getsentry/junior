import * as z from "zod";
import { isPushServiceEndpoint } from "../../chat/notifications/push-endpoint";
import { notificationScheduleSchema } from "../../chat/notifications/schedule";

export { notificationScheduleSchema };
export {
  DEFAULT_NOTIFICATION_SCHEDULE,
  isWithinNotificationSchedule,
} from "../../chat/notifications/schedule";
export type { NotificationSchedule } from "../../chat/notifications/schedule";

const notificationTimezoneSourceSchema = z.enum([
  "manual",
  "slack",
  "saved",
  "default",
]);

export const pushDeviceSchema = z
  .object({
    addedAt: z.string(),
    endpoint: z.string().optional(),
    id: z.string().min(1),
    kind: z.enum(["web", "apns"]),
    name: z.string().optional(),
    token: z.string().optional(),
  })
  .strict();

export type PushDevice = z.output<typeof pushDeviceSchema>;

export const pushDeviceParamsSchema = pushDeviceSchema.pick({ id: true });

export const notificationSettingsSchema = z
  .object({
    publicKey: z.string().min(1).optional(),
    schedule: notificationScheduleSchema,
    timezone: z.string().min(1),
    timezoneSource: notificationTimezoneSourceSchema,
    slackPausedNow: z.boolean().optional(),
    devices: z.array(pushDeviceSchema),
  })
  .strict();

export type NotificationSettings = z.output<typeof notificationSettingsSchema>;

export const pushSubscriptionBodySchema = z
  .object({
    endpoint: z
      .string()
      .max(2048)
      .refine(isPushServiceEndpoint, "Unknown push service."),
    expirationTime: z.number().nullable().optional(),
    keys: z
      .object({
        auth: z.string().min(1).max(256),
        p256dh: z.string().min(1).max(256),
      })
      .strict(),
  })
  .strict();

export const pushSubscriptionDeleteBodySchema = z
  .object({ endpoint: z.string().url().max(2048) })
  .strict();

export const apnsTokenBodySchema = z
  .object({
    kind: z
      .enum(["apns", "apns_widget", "apns_live_activity_start"])
      .default("apns"),
    bundleId: z.string().regex(/^[A-Za-z0-9.-]{1,155}$/, "Invalid bundle ID."),
    deviceName: z.string().min(1).max(255).optional(),
    environment: z.enum(["development", "production"]),
    token: z.string().regex(/^[0-9a-f]{64,200}$/i, "Invalid device token."),
  })
  .strict();

export const apnsTokenDeleteBodySchema = apnsTokenBodySchema.pick({
  kind: true,
  token: true,
});

export const testNotificationResponseSchema = z
  .object({ delivered: z.number().int().nonnegative() })
  .strict();
