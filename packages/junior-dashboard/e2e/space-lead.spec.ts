import { NOW_MS } from "../src/mock-reporting/fixtures";
import { conversationMenuRow } from "./conversationMenu";
import { expectRequestBudget } from "./request-budget";
import { expect, test } from "./test";
import { desktop, mobile, screenshot } from "./screenshot";

const BILLING_ID = "6f1c2a7e-3b4d-4e5f-8a6b-7c8d9e0f1a21";
const BILLING = `/spaces/${BILLING_ID}`;
const MOBILE_APP = "/spaces/6f1c2a7e-3b4d-4e5f-8a6b-7c8d9e0f1a22";
const DOCS = "/spaces/6f1c2a7e-3b4d-4e5f-8a6b-7c8d9e0f1a23";

const LEAD_REPLY =
  "Started both and watching them. I'll report back here when one needs you or finishes.";
const LATENCY_FINISHED = '"Investigate checkout latency" finished a Turn.';
const SENTAUR_WAITING =
  '"Triage Sentaur GoCD deployment failures" waits on the person.';

test("a Space page shows its Lead and the Conversations it started", async ({
  page,
  dashboard,
}) => {
  // The fixture Conversations finished "today" at fixture time.
  await page.clock.setFixedTime(NOW_MS);
  await page.setViewportSize(desktop);
  await page.goto(`${dashboard.baseURL}${BILLING}`);
  const transcript = page.getByLabel("Conversation transcript");
  await expect(transcript.getByText(LEAD_REPLY)).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Billing migration" }),
  ).toBeVisible();
  // Members share the Lead: another member's request is in it too.
  await expect(transcript.getByText("Avery Chen")).toBeVisible();
  // The Lead is Junior, so its replies carry the agent's name.
  await expect(
    transcript.getByText("Junior", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    transcript.getByRole("separator", { name: "Today" }),
  ).toBeVisible();

  // The Lead's children show as child agent rows, as in any parent's
  // transcript. The duration tells them from the agent update rows.
  const child = (title: string) =>
    transcript.getByRole("link", { name: new RegExp(`^${title} \\d+[smh]`) });
  const working = child("Investigate checkout latency");
  await expect(child("Triage Sentaur GoCD deployment failures")).toBeVisible();
  await expect(child("Deployment investigation failed")).toBeVisible();
  await expect(working).toBeVisible();
  await expect(child("Checkout latency triage")).toBeVisible();

  // Agent updates fold into activity, even the ones that need a person:
  // the child agent rows and the Lead's replies show them.
  await expect(transcript.getByText(LATENCY_FINISHED).first()).toBeHidden();
  await expect(transcript.getByText(SENTAUR_WAITING)).toBeHidden();
  await expect(
    transcript.getByText('"Deployment investigation failed" failed.'),
  ).toBeHidden();

  // The Lead's Participants are its Space's members, and the full list of
  // its Threads shows the finished ones.
  const details = page.getByRole("complementary", {
    name: "Conversation details",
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
  await working.scrollIntoViewIfNeeded();
  await screenshot(page, "space-lead");

  // The folded row opens in place to the updates.
  await transcript.getByRole("button", { name: /^3 events/ }).click();
  await expect(transcript.getByText(LATENCY_FINISHED)).toHaveCount(2);
  await expect(transcript.getByText(LATENCY_FINISHED).first()).toBeVisible();
  await expect(transcript.getByText(SENTAUR_WAITING)).toBeVisible();

  // A message from the page goes to the Lead, not to a new Conversation.
  const sends: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== "POST") return;
    if (/^\/api\/conversations(\/[^/]+\/messages)?$/.test(path)) {
      sends.push(path);
    }
  });
  const reply = page.getByLabel("Continue this conversation");
  await reply.fill("Check the deploy");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(transcript.getByText("Check the deploy")).toBeVisible();
  expect(sends).toEqual([
    expect.stringMatching(
      /^\/api\/conversations\/local%3Aweb%3A[^/]+\/messages$/,
    ),
  ]);

  // A child agent row opens its Conversation.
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
        page.getByLabel("Conversation transcript").getByText(LEAD_REPLY),
      ).toBeVisible();
    },
    // A Lead shows Conversation details and the outline, so it reads its
    // Inbox items, To-dos, Watches, and outline as any Conversation does.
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
  const { rootConversationId } = (await space.json()) as {
    rootConversationId: string;
  };
  await page.goto(
    `${dashboard.baseURL}/conversations/${encodeURIComponent(rootConversationId)}`,
  );
  await expect(
    page.getByLabel("Conversation transcript").getByText(LEAD_REPLY),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Billing migration" }),
  ).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Conversation details" }),
  ).toBeVisible();
  // A Space is always in the pane, so its menu has no Pin or Unpin.
  await page.getByRole("button", { name: "Conversation menu" }).click();
  await expect(conversationMenuRow(page, "Edit Space")).toBeVisible();
  await expect(conversationMenuRow(page, "Rename")).toHaveCount(0);
  await expect(conversationMenuRow(page, /^(Pin|Unpin)$/)).toHaveCount(0);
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
  await expect(page.getByLabel("Continue this conversation")).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Conversation details" }),
  ).toBeVisible();
  await screenshot(page, "space-lead-empty");
});

test("a non-member reads a public Lead and joins it to message", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize(desktop);
  await page.goto(`${dashboard.baseURL}${DOCS}`);
  const transcript = page.getByLabel("Conversation transcript");
  await expect(
    transcript.getByText(
      "Which onboarding pages still describe the old setup flow?",
    ),
  ).toBeVisible();
  // As in any public Conversation, only a Participant posts, so they Join.
  await expect(
    page.getByRole("button", { name: "Join", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Continue this conversation")).toHaveCount(0);
  await screenshot(page, "space-lead-non-member");
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("a phone shows the Lead, and its Space's details in a sheet", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize(mobile);
    await page.goto(`${dashboard.baseURL}${BILLING}`);
    await expect(
      page.getByLabel("Conversation transcript").getByText(LEAD_REPLY),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Billing migration" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Conversation menu" }).click();
    await conversationMenuRow(page, "Conversation details").click();
    const sheet = page.getByRole("dialog", { name: "Conversation details" });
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
  });
});
