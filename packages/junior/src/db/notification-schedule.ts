import * as z from "zod";
import { isValidTimeZone } from "@/time-zone";

const clockTimePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

export const notificationScheduleSchema = z
  .object({
    followSlack: z.boolean().optional(),
    pushReplies: z.boolean().optional(),
    workingHoursOnly: z.boolean(),
    days: z
      .array(z.number().int().min(0).max(6))
      .max(7)
      .refine((days) => new Set(days).size === days.length, {
        message: "Days must be unique.",
      }),
    start: z.string().regex(clockTimePattern),
    end: z.string().regex(clockTimePattern),
    timezone: z
      .string()
      .min(1)
      .max(64)
      .refine(isValidTimeZone, { message: "Unknown timezone." })
      .optional(),
  })
  .strict()
  .refine((schedule) => schedule.start !== schedule.end, {
    message: "Start and end must differ.",
    path: ["end"],
  });

export type NotificationSchedule = z.output<typeof notificationScheduleSchema>;
