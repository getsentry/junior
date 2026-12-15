import { defineConfig } from "nitro";
import { juniorNitro } from "@sentry/junior/nitro";
import {
  exampleDashboardAuthRequired,
  exampleDashboardMockThreads,
} from "./dashboard.ts";

export default defineConfig({
  preset: "vercel",
  modules: [
    juniorNitro({
      dashboard: {
        authRequired: exampleDashboardAuthRequired(),
        mockConversations: exampleDashboardMockThreads(),
      },
      plugins: "./plugins",
    }),
  ],
  routes: {
    "/**": { handler: "./server.ts" },
  },
});
