import type { PluginInboxSubjectKind } from "@sentry/junior-plugin-api";

export const LINEAR_SUBJECT_KINDS = {
  issue: "issue",
} as const;

export const linearInboxSubjectKinds: PluginInboxSubjectKind[] = [
  {
    kind: LINEAR_SUBJECT_KINDS.issue,
    label: "Ticket",
    owner: "annotation",
  },
];
