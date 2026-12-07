import { conversationMenuRow } from "./conversationMenu";
import { desktop, mobile, screenshot } from "./screenshot";
import type { Locator } from "@playwright/test";
import { mockConversationDetail } from "./mock-reports";
import { expect, test } from "./test";

// A public Conversation.
const PUBLIC_CONVERSATION_ID = "slack:CQA123:1770000000.000100";
// The viewer takes part, so the page shows its details.
const PARTICIPANT_CONVERSATION_ID = "slack:CQA123:1770003600.000200";

const conversationPath = (id: string) =>
  `/conversations/${encodeURIComponent(id)}`;

/** Type into the picker and wait until its search answers. */
async function searchFor(scope: Locator, text: string) {
  await scope.getByRole("combobox").fill(text);
  await expect(
    scope.getByRole("listbox", { includeHidden: true }),
  ).toHaveAttribute("aria-busy", "false");
}

test("Invite adds the people that the picker finds to a public conversation", async ({
  dashboard,
  page,
}) => {
  const invites: unknown[] = [];
  await page.route("**/api/conversations/*/participants", async (route) => {
    invites.push(route.request().postDataJSON());
    await route.fallback();
  });
  await page.setViewportSize(desktop);
  await page.goto(
    `${dashboard.baseURL}${conversationPath(PUBLIC_CONVERSATION_ID)}`,
  );
  const details = page.getByRole("complementary", {
    exact: true,
    name: "Conversation details",
  });
  const trigger = details
    .getByRole("region", { name: "Participants" })
    .getByRole("button", { name: /^Participants/ });
  await trigger.click();
  const participants = page.getByRole("dialog", { name: "Participants" });
  await expect(participants).toContainText("Anyone can read it.");
  const search = participants.getByRole("combobox", { name: "Invite people" });
  await expect(search).toBeFocused();

  await searchFor(participants, "nobody");
  await expect(participants.getByRole("status")).toHaveText("No people match.");
  // Arrow keys move between people, and Enter chooses one.
  await searchFor(participants, "e");
  await expect(
    participants.getByRole("option", { name: /Avery Chen/ }),
  ).toHaveAttribute("aria-selected", "true");
  // ArrowUp wraps to the last person.
  await search.press("ArrowUp");
  await expect(
    participants.getByRole("option", { name: /Morgan Lee/ }),
  ).toHaveAttribute("aria-selected", "true");
  await search.press("ArrowDown");
  await search.press("ArrowDown");
  await expect(
    participants.getByRole("option", { name: /Casey Nguyen/ }),
  ).toHaveAttribute("aria-selected", "true");
  await screenshot(page, "people-picker-invite", {
    lightTheme: true,
    target: participants,
    view: "desktop",
  });
  // Choosing a person Invites them at once, and the list shows them.
  const invited = page.waitForResponse("**/api/conversations/*/participants");
  await search.press("Enter");
  await invited;
  expect(invites).toEqual([{ userId: "mock-user-U456" }]);
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();

  // Escape clears the search.
  await searchFor(participants, "ave");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(participants.getByRole("option")).toHaveCount(0);

  // Enter before new results arrive waits for them, and does not Invite the
  // person highlighted in the last results.
  await searchFor(participants, "e");
  await expect(
    participants.getByRole("option", { name: /Avery Chen/ }),
  ).toHaveAttribute("aria-selected", "true");
  const queued = page.waitForResponse("**/api/conversations/*/participants");
  await search.fill("cas");
  await search.press("Enter");
  await queued;
  expect(invites).toEqual([
    { userId: "mock-user-U456" },
    { userId: "mock-user-U456" },
  ]);
  await expect(search).toHaveValue("");

  // Text typed while an Invite runs stays when it ends.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/conversations/*/participants", async (route) => {
    await held;
    await route.fallback();
  });
  await searchFor(participants, "cas");
  const sent = page.waitForRequest("**/api/conversations/*/participants");
  const answered = page.waitForResponse("**/api/conversations/*/participants");
  await search.press("Enter");
  await sent;
  await search.fill("ave");
  release();
  await answered;
  await expect(
    participants.getByRole("option", { name: /Avery Chen/ }),
  ).toBeVisible();
  await expect(search).toHaveValue("ave");
  await search.press("Escape");

  // A failed Invite keeps the search, with an error.
  await page.route("**/api/conversations/*/participants", (route) =>
    route.fulfill({ status: 500 }),
  );
  await searchFor(participants, "ave");
  const failed = page.waitForResponse("**/api/conversations/*/participants");
  await expect(
    participants.getByRole("option", { name: /Avery Chen/ }),
  ).toHaveAttribute("aria-selected", "true");
  await search.press("Enter");
  await failed;
  await expect(participants).toContainText("Could not add Avery Chen.");
  await expect(search).toHaveValue("ave");
  // Escape clears the search and its error.
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(participants).not.toContainText("Could not add");
  // Escape in an empty search closes the dialog.
  await search.press("Escape");
  await expect(participants).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("the Participants sheet opens from a phone's details sheet", async ({
  dashboard,
  page,
}) => {
  await page.setViewportSize(mobile);
  await page.goto(
    `${dashboard.baseURL}${conversationPath(PUBLIC_CONVERSATION_ID)}`,
  );
  await page.getByRole("button", { name: "Conversation menu" }).click();
  await conversationMenuRow(page, "Conversation details").click();
  await page
    .getByRole("dialog", { name: "Conversation details" })
    .getByRole("region", { name: "Participants" })
    .getByRole("button", { name: /^Participants/ })
    .click();
  const participants = page.getByRole("dialog", { name: "Participants" });
  await searchFor(participants, "e");
  await expect(
    participants.getByRole("option", { name: /Avery Chen/ }),
  ).toBeVisible();
  await screenshot(page, "people-picker-invite", {
    lightTheme: true,
    view: "mobile",
  });
});

for (const [name, change] of [
  // The API refuses Invite here, so the detail has no `canInvite`.
  ["Slack-backed private", { canInvite: undefined, visibility: "private" }],
  [
    "archived",
    { archivedAt: "2026-02-02T00:00:00.000Z", visibility: "public" },
  ],
] as const) {
  test(`a ${name} conversation offers no Invite`, async ({
    dashboard,
    page,
  }) => {
    await page.route(
      (url) =>
        url.pathname ===
        `/api/conversations/${encodeURIComponent(PARTICIPANT_CONVERSATION_ID)}`,
      async (route) => {
        await route.fulfill({
          json: { ...(await mockConversationDetail(route)), ...change },
        });
      },
    );
    await page.setViewportSize(desktop);
    await page.goto(
      `${dashboard.baseURL}${conversationPath(PARTICIPANT_CONVERSATION_ID)}`,
    );
    await page
      .getByRole("complementary", { exact: true, name: "Conversation details" })
      .getByRole("region", { name: "Participants" })
      .getByRole("button", { name: /^Participants/ })
      .click();
    const participants = page.getByRole("dialog", { name: "Participants" });
    await expect(
      participants
        .getByRole("list", { name: "Participants" })
        .getByRole("listitem")
        .first(),
    ).toBeVisible();
    await expect(participants.getByRole("combobox")).toHaveCount(0);
  });
}
