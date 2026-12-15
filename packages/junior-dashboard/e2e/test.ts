import { expect, test as base } from "@playwright/test";
import {
  mockDashboardApis,
  resetDashboardMockState,
  startDashboardE2eServer,
  releaseHeldRequests,
  trackOpenRequests,
  type DashboardE2eServer,
} from "./harness";
import { trackReactRoots } from "./screenshot";

export type DashboardOptions = {
  controlTimers: boolean;
};

type DashboardWorkerFixtures = {
  dashboard: DashboardE2eServer;
};

export const test = base.extend<DashboardOptions, DashboardWorkerFixtures>({
  controlTimers: [false, { option: true }],
  dashboard: [
    async ({}, use) => {
      const server = await startDashboardE2eServer();
      await use(server);
      await server.close();
    },
    { scope: "worker", timeout: 60_000 },
  ],
  page: async (
    { page, controlTimers, dashboard: _dashboard },
    use,
    testInfo,
  ) => {
    await resetDashboardMockState();
    await trackReactRoots(page);
    await mockDashboardApis(page, { controlTimers });
    const requests = trackOpenRequests(page);
    await use(page);
    try {
      if (testInfo.status === testInfo.expectedStatus) {
        await releaseHeldRequests(page);
        await requests.expectNoneOpen();
      }
    } finally {
      await page.unrouteAll();
    }
  },
});

export { expect };
