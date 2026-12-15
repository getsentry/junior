import { expect, test } from "./test";
import { DASHBOARD_BUILD_HEADER } from "../src/dashboard-version";

// Each step moves the page clock past the 5s versions poll.
test.use({ controlTimers: true });

test("a newer client build offers a refresh until it is closed", async ({
  page,
  dashboard,
}) => {
  let serverBuild = "dashboard-next0001.js styles-NEXT0001.css";
  let versionReads = 0;
  await page.route("**/api/versions*", async (route) => {
    await route.fulfill({
      headers: { [DASHBOARD_BUILD_HEADER]: serverBuild },
      json: {
        threadDetails: {},
        threads: "mock",
        inboxItems: "mock",
        spend: "mock",
      },
    });
    versionReads += 1;
  });
  const poll = async () => {
    const count = versionReads;
    await page.clock.runFor(5_000);
    await expect.poll(() => versionReads).toBeGreaterThan(count);
  };
  const loads: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document") loads.push(request.url());
  });
  await page.goto(`${dashboard.baseURL}/inbox`);

  const toast = page.getByRole("dialog", { name: "New version available" });
  await poll();
  await expect(toast).toBeVisible();

  // Closed, it stays closed for that build.
  // The stack shows its close buttons to assistive tech once it expands.
  await toast.hover();
  await toast.getByRole("button", { name: "Close toast" }).click();
  // The closed toast leaves on the next frames, which the poll runs.
  await poll();
  await expect(toast).toHaveCount(0);

  // The next build offers it again, and Refresh loads it.
  serverBuild = "dashboard-next0002.js styles-NEXT0002.css";
  await poll();
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Refresh" }).click();
  await expect.poll(() => loads).toHaveLength(2);
  await expect(page.getByRole("heading", { name: "To do" })).toBeVisible();
});
