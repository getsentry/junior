import assert from "node:assert/strict";
import test from "node:test";
import {
  checkBudget,
  collectViolations,
  countSpecViolations,
  duplicateHelpers,
} from "./check-e2e-budget.mjs";

const SPEC = "packages/junior-dashboard/e2e/inbox/a.spec.ts";

function spec(body) {
  return ['test("a journey", async ({ page }) => {', ...body, "});", ""].join(
    "\n",
  );
}

test("counts tests over the line, navigation, and screenshot budgets", () => {
  const long = spec(Array.from({ length: 80 }, () => "  await step();"));
  const busy = spec([
    "  await page.goto(url);",
    "  await page.reload();",
    "  await page.reload();",
    "  await page.goto(other);",
    '  await screenshot(page, "one");',
    '  await screenshot(page, "two");',
    '  await screenshot(page, "three");',
  ]);
  assert.deepEqual(countSpecViolations(`${long}${busy}`), {
    "test-length": 1,
    navigations: 1,
    screenshots: 1,
    "variant-loop": 0,
    "fixed-time": 0,
  });
});

test("counts tests declared in a loop, not loops inside a test", () => {
  const contents = [
    "for (const view of [desktop, mobile]) {",
    "  test(`shows the card (${view.name})`, async ({ page }) => {",
    "    await page.setViewportSize(view);",
    "  });",
    "}",
    "",
    'test("walks rows", async ({ page }) => {',
    "  for (const row of rows) {",
    "    await expect(row).toBeVisible();",
    "  }",
    "});",
    "",
  ].join("\n");
  assert.equal(countSpecViolations(contents)["variant-loop"], 1);
});

test("counts own time limits and fixed waits, not zero-delay yields", () => {
  const contents = spec([
    "  test.setTimeout(60_000);",
    "  await new Promise((resolve) => setTimeout(resolve, 250));",
    "  await new Promise((resolve) => setTimeout(resolve, 0));",
  ]);
  assert.equal(countSpecViolations(contents)["fixed-time"], 2);
});

test("allows counts at or below the baseline and asks to lower stale entries", () => {
  const violations = collectViolations([
    {
      path: SPEC,
      contents: spec(["  test.slow();"]),
    },
    {
      path: "packages/junior-dashboard/e2e/harness.ts",
      contents: "setTimeout(resolve, 100);",
    },
  ]);
  assert.deepEqual(violations["fixed-time"], { [SPEC]: 1 });
  assert.deepEqual(
    checkBudget(violations, { "fixed-time": { [SPEC]: 1 } }),
    [],
  );
  const [grew] = checkBudget(violations, {});
  assert.match(grew, /must not set their own time limit/);
  const [stale] = checkBudget(violations, { "fixed-time": { [SPEC]: 3 } });
  assert.match(stale, /lower the entry/);
});

test("reports E2E helpers that share a file name", () => {
  const [error, ...rest] = duplicateHelpers([
    "packages/junior-dashboard/e2e/conversationMenu.ts",
    "packages/junior-dashboard/e2e/inbox/conversationMenu.ts",
    "packages/junior-dashboard/e2e/inbox/a.spec.ts",
    "packages/junior-dashboard/e2e/a.spec.ts",
  ]);
  assert.deepEqual(rest, []);
  assert.match(error, /must not share a file name/);
});
