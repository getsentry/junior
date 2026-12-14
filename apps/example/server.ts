import { initSentry } from "@sentry/junior/instrumentation";

initSentry();

const [
  { createApp },
  { exampleDashboardAuthRequired, exampleDashboardMockThreads },
  { plugins },
  { withExampleLivePreview },
] = await Promise.all([
  import("@sentry/junior"),
  import("./dashboard.ts"),
  import("./plugins.ts"),
  import("./live-preview.ts"),
]);

const { app } = await createApp({
  allowedDomains: ["sentry.io"],
  dashboard: {
    authRequired: exampleDashboardAuthRequired(),
    mockConversations: exampleDashboardMockThreads(),
  },
  plugins,
  configDefaults: {
    "sentry.org": "sentry",
  },
});

export default withExampleLivePreview(app);
