import * as z from "zod";

import {
  WINDOW_SEVEN_DAY_HOURS,
  fillUtcDays,
  fillUtcHours,
  sumUtcHoursIntoSixHours,
} from "./reporting-window";

export const dailyThreadActivitySchema = z
  .object({
    active: z.number(),
    threads: z.number(),
    date: z.string(),
    durationMs: z.number(),
    failed: z.number(),
    tokens: z.number().optional(),
  })
  .strict();

export type DailyThreadActivity = z.infer<typeof dailyThreadActivitySchema>;

export function emptyActivityDay(date: string): DailyThreadActivity {
  return {
    active: 0,
    threads: 0,
    date,
    durationMs: 0,
    failed: 0,
  };
}

export function activityDays(
  days: Map<string, DailyThreadActivity>,
  nowMs: number,
  count: number,
): DailyThreadActivity[] {
  return fillUtcDays({
    count,
    empty: emptyActivityDay,
    nowMs,
    rows: days,
  });
}

export function activityHours(
  hours: Map<string, DailyThreadActivity>,
  nowMs: number,
): DailyThreadActivity[] {
  return fillUtcHours({
    count: WINDOW_SEVEN_DAY_HOURS,
    empty: emptyActivityDay,
    nowMs,
    rows: hours,
  });
}

export function activitySixHours(
  hours: Map<string, DailyThreadActivity> | readonly DailyThreadActivity[],
  nowMs: number,
): DailyThreadActivity[] {
  const series =
    hours instanceof Map ? activityHours(hours, nowMs) : [...hours];
  return sumUtcHoursIntoSixHours({
    empty: emptyActivityDay,
    hours: series,
    nowMs,
  });
}
