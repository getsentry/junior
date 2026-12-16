import { NOW_MS } from "../src/mock-reporting/fixtures";
import { threadMenuRow } from "./conversationMenu";
import { expectRequestBudget } from "./request-budget";
import { expect, test } from "./test";
import { desktop, mobile, screenshot } from "./screenshot";

const BILLING_ID = "6f1c2a7e-3b4d-4e5f-8a6b-7c8d9e0f1a21";
const BILLING = `/spaces/${BILLING_ID}`;
const MOBILE_APP = "/spaces/6f1c2a7e-3b4d-4e5f-8a6b-7c8d9e0f1a22";

const LEAD_REPLY =
  "The checkout spike came from a cache eviction. I couldn’t verify the deploy failure because GoCD denied access.";
const LATENCY_FINISHED = '"Investigate checkout latency" finished a Turn.';
const SENTAUR_WAITING =
  '"Triage Sentaur GoCD deployment failures" waits on the person.';

test("a Space page shows its Lead and the Conversations it started", async ({
  page,
  dashboard,
}) => {
  await page.clock.setFixedTime(NOW_MS);
  await page.setViewportSize(desktop);
  await page.goto(`${dashboard.baseURL}${BILLING}`);
  const transcript = page.getByLabel("Thread transcript");
  await expect(transcript.getByText(LEAD_REPLY)).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Billing migration" }),
  ).toBeVisible();
  await expect(transcript.getByText("Avery Chen")).toBeVisible();
  await expect(
    transcript.getByText("Junior", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    transcript.getByRole("separator", { name: "Today" }),
  ).toBeVisible();

  await expect(transcript.getByLabel("Junior reacted with ❌")).toBeVisible();
  await expect(transcript.getByLabel("Junior reacted with 👀")).toBeVisible();
  await expect(
    transcript.getByRole("status").filter({ hasText: "Needs your input" }),
  ).toBeVisible();
  await expect(transcript.getByText(/Started both/)).toHaveCount(0);

  const fold = transcript.getByText("4 child agents", { exact: true });
  const child = (title: string) =>
    transcript.getByRole("link", { name: title, exact: true });
  await expect(child("Investigate checkout latency")).toBeHidden();
  const card = transcript.getByRole("region", {
    name: /Asked Restart the stuck canary agents/,
  });
  await expect(card.getByRole("button", { name: "Leave them" })).toBeVisible();
  await screenshot(page, "space-lead");
  await fold.click();
  const working = child("Investigate checkout latency");
  await expect(child("Triage Sentaur GoCD deployment failures")).toBeVisible();
  await expect(child("Deployment investigation failed")).toBeVisible();
  await expect(working).toBeVisible();
  await expect(child("Checkout latency triage")).toBeVisible();

  // The chat omits individual child reports, even while the row is open.
  await expect(transcript.getByText(LATENCY_FINISHED).first()).toBeHidden();
  await expect(transcript.getByText(SENTAUR_WAITING)).toBeHidden();
  await expect(
    transcript.getByText('"Deployment investigation failed" failed.'),
  ).toBeHidden();

  const details = page.getByRole("complementary", {
    name: "Thread details",
  });
  await expect(
    details
      .getByRole("region", { name: "Participants" })
      .getByRole("button", { name: /^Participants, .*Avery Chen/ }),
  ).toBeVisible();
  await details
    .getByRole("region", { exact: true, name: "Agents" })
    .getByRole("button", { name: /^All \d+$/ })
    .click();
  await expect(
    details.getByRole("link", { name: /Plan the billing migration/ }),
  ).toBeVisible();
  await screenshot(page, "space-lead-reports");
  await fold.click();
  await page.getByRole("button", { name: "Thread menu" }).click();
  await threadMenuRow(page, "Open activity").click();
  await expect(page.getByLabel("Thread event log")).toBeVisible();
  await page.getByRole("button", { name: "Thread menu" }).click();
  await threadMenuRow(page, "Back to thread").click();
  await expect(transcript.getByText(LEAD_REPLY)).toBeVisible();

  await card.getByRole("button", { name: "Leave them" }).click();
  await card.getByRole("button", { name: "Send", exact: true }).click();
  await expect(card).toContainText("Answered");
  await expect(card).toContainText("Leave them");
  await expect(transcript.getByRole("status")).toContainText(
    "Checking results",
  );

  const sends: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== "POST") return;
    if (/^\/api\/threads(\/[^/]+\/messages)?$/.test(path)) {
      sends.push(path);
    }
  });
  const reply = page.getByLabel("Continue this thread");
  await reply.fill("Check the deploy");
  await reply.press("Enter");
  await expect(transcript.getByText("Check the deploy")).toBeVisible();
  expect(sends).toEqual([
    expect.stringMatching(/^\/api\/threads\/local%3Aweb%3A[^/]+\/messages$/),
  ]);

  // A child agent row opens its Conversation.
  await fold.click();
  await working.click();
  await expect(
    page.getByRole("heading", { name: "Investigate checkout latency" }),
  ).toBeVisible();
});

test("loads a Space page within its request budget", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize(desktop);
  await expectRequestBudget(
    page,
    async () => {
      await page.goto(`${dashboard.baseURL}${BILLING}`);
      await expect(
        page.getByLabel("Thread transcript").getByText(LEAD_REPLY),
      ).toBeVisible();
    },
    { requests: 19, serialRounds: 3 },
  );
});

test("the Lead's own link shows the Conversation header", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize(desktop);
  const space = await page.request.get(
    `${dashboard.baseURL}/api/spaces/${BILLING_ID}`,
  );
  const { rootThreadId } = (await space.json()) as {
    rootThreadId: string;
  };
  await page.goto(
    `${dashboard.baseURL}/conversations/${encodeURIComponent(rootThreadId)}`,
  );
  await expect(
    page.getByLabel("Thread transcript").getByText(LEAD_REPLY),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Billing migration" }),
  ).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Thread details" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Thread menu" }).click();
  await expect(threadMenuRow(page, "Edit Space")).toBeVisible();
  await expect(threadMenuRow(page, "Rename")).toHaveCount(0);
  await expect(threadMenuRow(page, /^(Pin|Unpin)$/)).toHaveCount(0);
});

test("home opens the Inbox, and the pane has no Lead", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize(desktop);
  await page.goto(dashboard.baseURL);
  await expect(page).toHaveURL(`${dashboard.baseURL}/inbox`);
  const primary = page.getByRole("navigation", { name: "Primary" });
  await expect(
    primary.getByRole("link", { name: /^Inbox, \d+ waiting$/ }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    primary.getByRole("link", { name: "Lead", exact: true }),
  ).toHaveCount(0);
});

test("a new Lead opens as an empty Conversation", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize(desktop);
  await page.goto(`${dashboard.baseURL}${MOBILE_APP}`);
  await expect(page.getByRole("heading", { name: "Mobile app" })).toBeVisible();
  await expect(page.getByLabel("Continue this thread")).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Thread details" }),
  ).toBeVisible();
  await screenshot(page, "space-lead-empty");
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("a phone shows the Lead, its Space's menu, and its details in a sheet", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize(mobile);
    await page.goto(`${dashboard.baseURL}${BILLING}`);
    await expect(
      page.getByLabel("Thread transcript").getByText(LEAD_REPLY),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Billing migration" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Thread menu" }).click();
    await expect(threadMenuRow(page, "Leave")).toBeVisible();
    await threadMenuRow(page, "Thread details").click();
    const sheet = page.getByRole("dialog", { name: "Thread details" });
    await expect(
      sheet
        .getByRole("region", { name: "Participants" })
        .getByRole("button", { name: /^Participants, .*Avery/ }),
    ).toBeVisible();
    await sheet
      .getByRole("region", { exact: true, name: "Agents" })
      .getByRole("button", { name: /^All \d+$/ })
      .click();
    await expect(
      page
        .getByRole("dialog", { name: "Agents" })
        .getByRole("link", { name: /Plan the billing migration/ }),
    ).toBeVisible();

    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await page.getByRole("link", { name: "Back to the Inbox entries" }).click();
    await expect(page).toHaveURL(/\/inbox$/);
  });
});
