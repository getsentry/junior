import type { ThreadReportMessageEvent } from "@sentry/junior/api/schema";

export const valid: ThreadReportMessageEvent["objectType"] = "task";
// @ts-expect-error Public object types must reject numbers.
export const invalid: ThreadReportMessageEvent["objectType"] = 12345;
