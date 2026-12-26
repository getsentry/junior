import { mockAutomationEditor } from "../automation-editor-fixture";
import { expect, test } from "../test";
import { automationReport } from "../automation-fixture";

test.describe("new UI", () => {
  test("runs an active scheduled automation now from its page", async ({
    page,
    dashboard,
  }) => {
    const editor = await mockAutomationEditor(page, "scheduled");
    const summary = structuredClone(
      automationReport.automations.find(({ id }) => id === "scheduled-1")!,
    );
    await page.route("**/api/automations/scheduled-1", (route) =>
      route.fulfill({ json: summary }),
    );
    const runs: string[] = [];
    await page.route("**/api/automations/scheduled-1/run", (route) => {
      runs.push(route.request().method());
      return runs.length === 1
        ? route.fulfill({
            status: 409,
            json: {
              error: "The Automation changed. Try again.",
              code: "conflict",
            },
          })
        : route.fulfill({ json: editor.value });
    });
    await page.goto(`${dashboard.baseURL}/automations/scheduled-1`);
    const runNow = page.getByRole("button", { name: "Run now", exact: true });
    await runNow.click();
    await expect(
      page.getByText("Could not run this automation."),
    ).toBeVisible();
    await runNow.click();
    await expect(page.getByText("Run queued", { exact: true })).toBeVisible();
    await expect(page.getByText("Could not run this automation.")).toHaveCount(
      0,
    );
    expect(runs).toEqual(["POST", "POST"]);

    summary.ownedByViewer = false;
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await expect(runNow).toHaveCount(0);
  });
});
