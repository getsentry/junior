import { CONVERSATION_VERSION_HEADER } from "@sentry/junior/api/schema";
import type { Page } from "@playwright/test";

import {
  openConversationInApp,
  requestedConversationIds,
  withRequestedMailbox,
} from "./harness";
import { mobile, desktop } from "./screenshot";
import { expect, test } from "./test";
import { mockConversationDetail } from "./mock-reports";

// The mock Conversation's last reply already holds this dev preview card.
const CONVERSATION_ID = "internal:object-cards-qa";
const PREVIEW_KEY = "artifact-preview:ingest-latency-a1b2";
const PREVIEW_TITLE = "Ingest latency";

test.use({ controlTimers: true });

/**
 * Open the mock Conversation and return a step that posts a new reply with
 * the dev preview card, as a tool call does while the reader watches.
 */
async function openWithLiveReply(page: Page, baseURL: string) {
  let version = 1;
  let replied = false;
  let versionReads = 0;
  await page.route("**/api/versions*", async (route) => {
    await route.fulfill({
      json: {
        conversations: "feed-1",
        inboxItems: "review-1",
        spend: "spend-1",
        conversationDetails: Object.fromEntries(
          requestedConversationIds(route).map((id) => [id, `1:${version}`]),
        ),
      },
    });
    versionReads += 1;
  });
  await page.route(
    (url) =>
      url.pathname ===
      `/api/conversations/${encodeURIComponent(CONVERSATION_ID)}`,
    async (route) => {
      const report = withRequestedMailbox(
        route,
        await mockConversationDetail(route),
      );
      if (replied) {
        report.events.push({
          seq: 100_000,
          createdAt: report.lastSeenAt,
          data: {
            type: "message",
            messageId: "preview-reply",
            role: "assistant",
            text: "The dev server is up.",
            cards: [{ kind: "object", plugin: "junior", key: PREVIEW_KEY }],
          },
        });
      }
      await route.fulfill({
        headers: { [CONVERSATION_VERSION_HEADER]: `1:${version}` },
        json: report,
      });
    },
  );
  // Opened in the app, so the page reads the detail through the route.
  await openConversationInApp(page, baseURL, CONVERSATION_ID);
  await expect(
    page.getByRole("button", { name: PREVIEW_TITLE }).first(),
  ).toBeVisible();
  // Move the clock one poll and wait for the check it starts.
  const tick = async () => {
    const reads = versionReads;
    await page.clock.runFor(5_000);
    await expect.poll(() => versionReads).toBeGreaterThan(reads);
  };
  // The first check learns the version that the page opened at.
  await tick();
  return async () => {
    replied = true;
    version += 1;
    await tick();
    await expect(page.getByText("The dev server is up.")).toBeVisible();
  };
}

test("a dev preview that a reply posts opens beside the transcript", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize(desktop);
  const reply = await openWithLiveReply(page, dashboard.baseURL);
  const panel = page.getByRole("complementary", { name: "Dev preview" });
  // The card that was there at open stays closed.
  await expect(panel).toHaveCount(0);
  await reply();
  await expect(panel.getByTitle(PREVIEW_TITLE)).toBeVisible();
});

test("a dev preview that a reply posts stays closed on a phone", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize(mobile);
  const reply = await openWithLiveReply(page, dashboard.baseURL);
  await reply();
  await expect(page.getByRole("dialog", { name: PREVIEW_TITLE })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("complementary", { name: "Dev preview" }),
  ).toHaveCount(0);
});

test("a resize drag over the dev preview frame moves the divider", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize({ height: 1000, width: 1920 });
  await openConversationInApp(page, dashboard.baseURL, CONVERSATION_ID);
  await page.getByRole("button", { name: PREVIEW_TITLE }).first().click();
  const frame = page
    .getByRole("complementary", { name: "Dev preview" })
    .getByTitle(PREVIEW_TITLE);
  await expect(frame).toBeVisible();
  const handle = page.getByRole("separator", { name: "Resize details panel" });
  const transcriptSize = async () =>
    Number(await handle.getAttribute("aria-valuenow"));
  const before = await transcriptSize();
  // The pointer ends over the frame, which would take its moves.
  // The frame lets go of the pointer during the drag, so skip the hit check.
  await handle.dragTo(frame, {
    force: true,
    targetPosition: { x: 300, y: 200 },
  });
  await expect.poll(transcriptSize).toBeGreaterThan(before + 5);
});

test("Details lists the artifacts, and a row opens the dev preview", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize(desktop);
  await openConversationInApp(page, dashboard.baseURL, CONVERSATION_ID);
  const details = page.getByRole("complementary", {
    name: "Conversation details",
  });
  // Artifacts are not outside work, so Linked work leaves them out.
  await details.getByRole("button", { name: /^All \d+/ }).click();
  await expect(details.getByRole("link").first()).toBeVisible();
  await expect(details.getByText(PREVIEW_TITLE)).toHaveCount(0);
  await details.getByRole("button", { name: "Back to details" }).click();
  const artifacts = details.getByRole("region", { name: "Artifacts" });
  await artifacts.getByRole("button", { name: PREVIEW_TITLE }).click();
  const panel = page.getByRole("complementary", { name: "Dev preview" });
  await expect(panel.getByTitle(PREVIEW_TITLE)).toBeVisible();
  // Closing the preview brings Details back.
  await panel.getByRole("button", { name: "Close dev preview" }).click();
  await expect(artifacts).toBeVisible();
});
