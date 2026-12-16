import type { PluginInboxSubjectKind } from "@sentry/junior-plugin-api";

export const VERCEL_SUBJECT_KINDS = {
  deployment: "deployment",
} as const;

export const vercelInboxSubjectKinds: PluginInboxSubjectKind[] = [
  {
    kind: VERCEL_SUBJECT_KINDS.deployment,
    label: "Deployment",
    owner: "annotation",
  },
];
