import type { PluginInboxSubjectKind } from "@sentry/junior-plugin-api";

export const GOOGLE_SUBJECT_KINDS = {
  calendarEvent: "calendar_event",
} as const;

export const googleInboxSubjectKinds: PluginInboxSubjectKind[] = [
  {
    kind: GOOGLE_SUBJECT_KINDS.calendarEvent,
    label: "Calendar event",
    owner: "annotation",
  },
];
