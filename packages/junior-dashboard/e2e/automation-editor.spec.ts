import type { Page } from "@playwright/test";
import { test, expect } from "./test";
import { screenshot } from "./screenshot";
import { mockAutomationEditor } from "./automation-editor-fixture";

async function saveChanges(page: Page, id: string) {
  const versionsRead = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/automations/${id}/versions`,
  );
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await versionsRead;
}

test("edits an Automation in place, preserves list state, and protects the draft", async ({
  page,
  dashboard,
}) => {
  const state = await mockAutomationEditor(page, "scheduled");
  await page.goto(
    `${dashboard.baseURL}/automations/scheduled-1?scope=mine&q=weekly`,
  );
  await page
    .getByRole("link", { name: "Edit automation", exact: true })
    .click();
  await expect(page).toHaveURL(
    /\/automations\/scheduled-1\/edit\?scope=mine&q=weekly/,
  );
  await expect(
    page
      .getByLabel("Automation navigation")
      .getByRole("link", { name: "Overview", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Weekly project summary",
  );
  const yourChanges = page.getByRole("complementary", {
    name: "Your changes",
  });
  await page.getByLabel("Title", { exact: true }).fill("Temporary title");
  await expect(yourChanges.getByText("Title", { exact: true })).toBeVisible();
  await expect(yourChanges).toContainText("Saved: Weekly project summary");
  await expect(yourChanges).toContainText("New: Temporary title");
  await yourChanges
    .getByRole("button", { name: "Undo title change", exact: true })
    .click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Weekly project summary",
  );
  await expect(
    yourChanges.getByText("No changes yet. Edit a section to see it here."),
  ).toBeVisible();
  await screenshot(page, "automation-editor");
  const previewRequest = page.waitForRequest((request) =>
    request.url().endsWith("/api/automations/scheduled-1/preview"),
  );
  await page.getByLabel("Time", { exact: true }).fill("10:00");
  expect((await previewRequest).postDataJSON()).toMatchObject({
    schedule: {
      kind: "recurring",
      frequency: "weekly",
      time: "10:00",
      timezone: "America/Los_Angeles",
      startDate: "2026-08-03",
      weekdays: ["monday"],
    },
  });
  await page.getByRole("button", { name: "Keep saved schedule" }).click();
  await expect(page.getByLabel("Time", { exact: true })).toHaveValue("09:00");

  await page
    .getByLabel("Instruction", { exact: true })
    .fill("Review the weekly changes and link the relevant issues.");
  await page.getByRole("link", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByText("Discard unsaved changes?", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(page.getByLabel("Instruction", { exact: true })).toHaveValue(
    "Review the weekly changes and link the relevant issues.",
  );
  await page.getByRole("button", { name: "Add message", exact: true }).click();
  await page
    .getByRole("button", { name: "Move message 2 up", exact: true })
    .click();
  await expect(page.getByLabel("Message 1 destination")).toHaveValue(
    "task_creator",
  );
  await page
    .getByRole("button", { name: "Move message 2 up", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Remove message 2", exact: true })
    .click();
  await saveChanges(page, "scheduled-1");
  await expect(page).toHaveURL(
    `${dashboard.baseURL}/automations/scheduled-1?scope=mine&q=weekly`,
  );
  expect(state.writes).toEqual([
    {
      kind: "scheduled",
      revision: "a".repeat(64),
      task: {
        kind: "instruction",
        instruction: "Review the weekly changes and link the relevant issues.",
      },
    },
  ]);
});

test("picks a cheaper model for future runs", async ({ page, dashboard }) => {
  const state = await mockAutomationEditor(page, "scheduled");
  await page.goto(`${dashboard.baseURL}/automations/scheduled-1/edit`);
  const model = page.getByRole("combobox", { name: "Model", exact: true });
  await expect(model.getByRole("option")).toHaveText([
    "Claude Opus 5.6 (default)",
    "Claude Sonnet 5.5",
    "Claude Haiku 5.5",
  ]);
  await model.selectOption("Claude Haiku 5.5");
  await expect(
    page.getByText("From $0.10 input and $0.50 output per million tokens."),
  ).toBeVisible();
  const yourChanges = page.getByRole("complementary", { name: "Your changes" });
  await expect(yourChanges).toContainText("Saved: Claude Opus 5.6 (default)");
  await expect(yourChanges).toContainText("New: Claude Haiku 5.5");
  await model.scrollIntoViewIfNeeded();
  await screenshot(page, "automation-editor-model");
  await saveChanges(page, "scheduled-1");
  expect(state.writes).toEqual([
    {
      kind: "scheduled",
      revision: "a".repeat(64),
      modelId: "anthropic/claude-haiku-5.5",
    },
  ]);
});

test("runs a skill with optional context instead of an instruction", async ({
  page,
  dashboard,
}) => {
  const state = await mockAutomationEditor(page, "scheduled");
  await page.route("**/api/skills", (route) =>
    route.fulfill({
      json: [
        {
          name: "release-check",
          description: "Check release readiness and post a short summary.",
          disableModelInvocation: true,
        },
        {
          name: "triage-incident",
          description: "Triage a live incident into a suspects-first note.",
        },
        {
          name: "diff-quality",
          description: "Run a quality pass on a diff before it ships itself.",
        },
        {
          name: "self-update",
          description: "Update this app to the latest Junior release.",
          pluginProvider: "github",
        },
        {
          name: "tpm",
          description: "Run the TPM bug digest from Linear.",
          pluginProvider: "linear",
        },
      ],
    }),
  );
  await page.route("**/api/skills/release-check", (route) =>
    route.fulfill({
      json: {
        name: "release-check",
        description: "Check release readiness and post a short summary.",
        disableModelInvocation: true,
        body: "# Release check\n\nCompare the release branch with `main`.",
      },
    }),
  );
  await page.goto(`${dashboard.baseURL}/automations/scheduled-1/edit`);
  await page.getByRole("button", { name: "Skill", exact: true }).click();
  await expect(
    page.getByText(
      "Pick a skill for Junior to run. Add context only when this automation needs more than the skill does.",
    ),
  ).toBeVisible();
  await page.getByLabel("Skill", { exact: true }).click();
  await screenshot(page, "automation-skill-picker", { view: "desktop" });
  const search = page.getByPlaceholder("Search by name or description");
  await search.fill("$self");
  await expect(
    page.getByRole("listbox", { name: "Suggestions" }).getByRole("option"),
  ).toHaveText([/^\$self-update/, /^\$diff-quality/]);
  await screenshot(page, "automation-skill-search", { view: "desktop" });
  await search.fill("release");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Skill", { exact: true })).toContainText(
    "Manual only",
  );
  await page.getByRole("button", { name: "View skill", exact: true }).click();
  const skillDrawer = page.getByRole("dialog", { name: "$release-check" });
  await expect(
    skillDrawer.getByRole("heading", { name: "Release check" }),
  ).toBeVisible();
  await expect(skillDrawer).toContainText("Compare the release branch");
  await screenshot(page, "automation-skill-drawer");
  await skillDrawer.getByRole("button", { name: "Raw", exact: true }).click();
  await expect(skillDrawer).toContainText("# Release check");
  await expect(skillDrawer).toContainText("`main`");
  await skillDrawer
    .getByRole("button", { name: "Close $release-check", exact: true })
    .click();
  await page.getByLabel("Skill", { exact: true }).click();
  await expect(search).toHaveValue("");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Add context", exact: true }).click();
  await page
    .getByLabel("Additional context", { exact: true })
    .fill("Only check getsentry/junior.");
  const yourChanges = page.getByRole("complementary", {
    name: "Your changes",
  });
  await expect(yourChanges).toContainText("What to run");
  await expect(yourChanges).toContainText(
    "New: $release-check · Only check getsentry/junior.",
  );
  await screenshot(page, "automation-skill-editor");
  await saveChanges(page, "scheduled-1");
  expect(state.writes).toEqual([
    {
      kind: "scheduled",
      revision: "a".repeat(64),
      task: {
        kind: "skill",
        skill: "release-check",
        context: "Only check getsentry/junior.",
      },
    },
  ]);

  state.value = {
    ...state.value,
    task: { kind: "skill", skill: "removed-check" },
  };
  await page.goto(`${dashboard.baseURL}/automations/scheduled-1/edit`);
  await expect(
    page.getByText(
      "$removed-check is no longer installed. This automation is blocked until you choose another skill or switch to an instruction.",
    ),
  ).toBeVisible();
  await expect(page.getByLabel("Skill", { exact: true })).toContainText(
    "Not found",
  );
  await screenshot(page, "automation-skill-missing");
});

test("keeps Event edits through validation, failed saves, and concurrent changes", async ({
  page,
  dashboard,
}) => {
  const state = await mockAutomationEditor(page, "event");
  let attempt = 0;
  await page.route("**/api/automations/event-1", async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    attempt++;
    if (attempt === 1)
      return route.fulfill({
        status: 503,
        json: { error: "Service unavailable" },
      });
    if (attempt === 2) {
      state.value = {
        ...state.value,
        title: "Changed in Slack",
        revision: "c".repeat(64),
      };
      return route.fulfill({
        status: 409,
        json: { error: "Changed while editing", code: "conflict" },
      });
    }
    return route.fallback();
  });
  await page.goto(`${dashboard.baseURL}/automations/event-1/edit`);
  await expect(page.getByLabel("Resource identifier")).toHaveValue(
    "getsentry/junior#42",
  );
  await screenshot(page, "automation-event-editor");
  await expect(page.getByLabel("closedBy", { exact: true })).toBeVisible();
  await page
    .getByRole("checkbox", { name: "issue opened", exact: true })
    .check();
  await expect(page.getByLabel("closedBy", { exact: true })).toHaveCount(0);
  await page.getByLabel("state", { exact: true }).selectOption("closed");
  await page.getByLabel("Instruction", { exact: true }).fill("");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByLabel("Instruction", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.getByLabel("Instruction", { exact: true })).toBeFocused();
  await page
    .getByLabel("Instruction", { exact: true })
    .fill("Summarize the issue and include a link.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(
    page.getByText("Service unavailable", { exact: false }),
  ).toBeVisible();
  await expect(page.getByLabel("Instruction", { exact: true })).toHaveValue(
    "Summarize the issue and include a link.",
  );
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("button", { name: "Review latest version" }).click();
  await expect(
    page.getByText("Compare your edits with the latest saved version"),
  ).toBeVisible();
  await screenshot(page, "automation-editor-conflict");
  await page.getByRole("button", { name: "Keep my changed fields" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Changed in Slack",
  );
  await saveChanges(page, "event-1");
  await expect(page).toHaveURL(`${dashboard.baseURL}/automations/event-1`);
  expect(state.writes).toEqual([
    {
      kind: "event",
      revision: "c".repeat(64),
      task: {
        kind: "instruction",
        instruction: "Summarize the issue and include a link.",
      },
      trigger: {
        namespace: "github",
        resourceType: "issue",
        identifier: "getsentry/junior#42",
        label: "Issue 42",
        events: ["issue.closed", "issue.opened"],
        match: { state: "closed" },
      },
    },
  ]);
});

test("replaces an Event trigger with one for any resource", async ({
  page,
  dashboard,
}) => {
  const state = await mockAutomationEditor(page, "event");
  await page.goto(`${dashboard.baseURL}/automations/event-1/edit`);
  await page.getByLabel("Resource type").selectOption("github:*");
  await page.getByRole("button", { name: "Replace trigger" }).click();
  await expect(page.getByLabel("Resource identifier")).toHaveCount(0);
  await page.getByLabel("Trigger name").fill("Closed issues");
  await page.getByRole("checkbox", { name: /^issue closed/ }).check();
  await screenshot(page, "automation-event-editor-any-resource");
  await expect(
    page.getByText('This trigger needs a "state" filter'),
  ).toBeVisible();
  await page.getByLabel("state", { exact: true }).selectOption("closed");
  await expect(
    page.getByText('This trigger needs a "state" filter'),
  ).toHaveCount(0);
  await saveChanges(page, "event-1");
  await expect(page).toHaveURL(`${dashboard.baseURL}/automations/event-1`);
  expect(state.writes).toEqual([
    expect.objectContaining({
      kind: "event",
      trigger: {
        namespace: "github",
        label: "Closed issues",
        events: ["issue.closed"],
        match: { state: "closed" },
      },
    }),
  ]);
});

test("public non-creators edit settings without creator credentials", async ({
  page,
  dashboard,
}) => {
  const state = await mockAutomationEditor(page, "event", "event-2");
  await page.goto(`${dashboard.baseURL}/automations/event-2/edit/`);
  await expect(
    page
      .getByLabel("Automation navigation")
      .getByRole("link", { name: "Overview", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByText(/You can edit it because it is in a public channel/),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Add message" })).toBeVisible();
  await page
    .getByLabel("Instruction", { exact: true })
    .fill("Notify responders and link the incident timeline.");
  await expect(
    page.getByText("Saving switches this automation to system credentials."),
  ).toBeVisible();
  await expect(
    page.getByRole("radio", { name: /Avery Chen’s connected accounts/ }),
  ).toBeDisabled();
  await screenshot(page, "automation-editor-public");
  await saveChanges(page, "event-2");
  await expect(page).toHaveURL(`${dashboard.baseURL}/automations/event-2`);
  expect(state.writes).toEqual([
    {
      kind: "event",
      revision: "a".repeat(64),
      task: {
        kind: "instruction",
        instruction: "Notify responders and link the incident timeline.",
      },
    },
  ]);
});

test("makes an earlier version active from version history", async ({
  page,
  dashboard,
}) => {
  const editor = await mockAutomationEditor(page, "scheduled");
  const definition = {
    title: editor.value.title,
    task: editor.value.task,
    credentialMode: editor.value.credentialMode,
    destination: editor.value.destination,
    outcomes: editor.value.outcomes,
    schedule:
      editor.value.kind === "scheduled" ? editor.value.schedule : undefined,
  };
  const versions = [
    {
      kind: "scheduled",
      version: 2,
      createdAt: "2026-08-04T16:00:00.000Z",
      editedBy: { slackUserId: "U456", fullName: "Avery Chen" },
      definition: {
        ...definition,
        task: { kind: "instruction", instruction: "Post a shorter summary" },
      },
    },
    {
      kind: "scheduled",
      version: 1,
      createdAt: "2026-07-28T16:00:00.000Z",
      editedBy: null,
      definition,
    },
  ];
  let activeVersion = 2;
  const activations: unknown[] = [];
  await page.route("**/api/automations/scheduled-1/versions", (route) =>
    route.fulfill({
      json: { versions, activeVersion, truncated: false },
    }),
  );
  await page.route(
    "**/api/automations/scheduled-1/versions/1/activate",
    (route) => {
      activations.push(route.request().postDataJSON());
      versions.unshift({
        ...versions.at(-1)!,
        version: 3,
        editedBy: { slackUserId: "U123", fullName: "Morgan" },
      });
      activeVersion = 3;
      return route.fulfill({ json: editor.value });
    },
  );
  await page.goto(`${dashboard.baseURL}/automations/scheduled-1`);
  await page
    .getByRole("complementary", { name: "Automation details" })
    .getByRole("link", { name: "Version 2" })
    .click();
  await expect(page).toHaveURL(/\/automations\/scheduled-1\/versions/);
  const versionList = page.getByRole("navigation", { name: "Versions" });
  await expect(versionList.getByText("Changed what to do")).toBeVisible();
  await expect(page.getByText("Compared with version 1")).toBeVisible();
  await expect(page.getByText("Added: Post a shorter summary")).toBeAttached();
  await screenshot(page, "automation-versions");
  await versionList.getByRole("button", { name: /^Version 1/ }).click();
  await expect(page).toHaveURL(/[?&]version=1(?:&|$)/);
  await page
    .getByRole("button", { name: "Make version 1 active", exact: true })
    .click();
  await page
    .getByRole("alertdialog", { name: "Make version 1 active?" })
    .getByRole("button", { name: "Make active" })
    .click();
  await expect(
    page.getByText("Version 1 is active again. It was saved as a new version."),
  ).toBeVisible();
  await expect(
    versionList.getByRole("button", { name: /^Version 3/ }),
  ).toContainText("Active");
  expect(activations).toEqual([{ revision: "a".repeat(64) }]);
});
