import type { Page } from "@playwright/test";

import { openThreadInApp } from "./harness";
import { desktop } from "./screenshot";
import { expect, test } from "./test";

// The mock Thread's last reply holds this dev preview card.
const THREAD_ID = "internal:object-cards-qa";
const PREVIEW_TITLE = "Ingest latency";
const ARTIFACT_DOMAIN = ".junior-artifacts.dev";
const DRAFT_BUILD_HOST = `abcdef1--ingest-latency-a1b2${ARTIFACT_DOMAIN}`;

const heading = {
  id: "c1",
  kind: "element",
  tag: "h1",
  text: "Ingest latency",
  source: "artifacts/ingest-latency-a1b2/main.tsx:12",
  comment: "Lead with the cause.",
};
const phrase = {
  id: "c2",
  kind: "text",
  tag: "p",
  text: "a slow Kafka partition",
  comment: "Which partition?",
};
const edited = { ...heading, comment: "Lead with the cause, not the number." };

// Stands in for a dev:preview page with the comments script. It answers
// `ready`, lists what the dashboard posts, and its buttons post the
// comments that a person's selections would.
const PREVIEW_PAGE = `<!doctype html><h1>Ingest latency</h1>
<button id="two">Comment twice</button>
<button id="edited">Keep the edited comment</button>
<ul aria-label="Received"></ul>
<script>
const post = (comments) =>
  parent.postMessage({ type: "junior-preview:comments", comments }, "*");
two.onclick = () => post(${JSON.stringify([heading, phrase])});
edited.onclick = () => post(${JSON.stringify([edited])});
addEventListener("message", (event) => {
  const item = document.createElement("li");
  item.textContent = JSON.stringify(event.data);
  document.querySelector("ul").append(item);
});
parent.postMessage({ type: "junior-preview:ready" }, "*");
</script>`;

/**
 * Open the preview beside the transcript. The open route sends the frame to
 * the artifact host that it names, which serves `html`.
 */
async function openPreview(page: Page, baseURL: string, html: string) {
  await page.route(
    (url) => url.pathname === "/_junior/artifacts/open",
    (route) => {
      const host = new URL(route.request().url()).searchParams.get("host");
      // A routed redirect skips the routes, so the page moves itself.
      return route.fulfill({
        body: `<script>location.replace("https://${host}/")</script>`,
        contentType: "text/html",
      });
    },
  );
  await page.route(
    (url) => url.hostname.endsWith(ARTIFACT_DOMAIN),
    (route) => route.fulfill({ body: html, contentType: "text/html" }),
  );
  await page.setViewportSize(desktop);
  await openThreadInApp(page, baseURL, THREAD_ID);
  await page.getByRole("button", { name: PREVIEW_TITLE }).first().click();
  const frame = page.frameLocator(`iframe[title="${PREVIEW_TITLE}"]`);
  await expect(frame.getByRole("heading")).toBeVisible();
  return {
    frame,
    panel: page.getByRole("complementary", { name: "Dev preview" }),
  };
}

test("comments from the dev preview send with the message", async ({
  page,
  dashboard,
}) => {
  const { frame, panel } = await openPreview(
    page,
    dashboard.baseURL,
    PREVIEW_PAGE,
  );
  // A message that the page lists as one it got from the dashboard.
  const received = (message: Record<string, boolean | string>) =>
    frame
      .getByRole("list", { name: "Received" })
      .getByText(JSON.stringify(message), { exact: true });
  const select = panel.getByRole("button", { name: "Select" });
  await select.click();
  await expect(select).toHaveAttribute("aria-pressed", "true");
  await expect(
    received({ type: "junior-preview:select", on: true }),
  ).toBeVisible();

  await frame.getByRole("button", { name: "Comment twice" }).click();
  const rows = page.getByRole("list", { name: "Comments on the preview" });
  await expect(rows.getByRole("listitem")).toHaveCount(2);

  // A click edits a row in place. The page owns the comment, so the edit
  // goes there.
  await rows.getByRole("button", { name: /^Edit comment 1/ }).click();
  const edit = rows.getByLabel("Edit comment 1");
  await edit.fill(edited.comment);
  await edit.press("Enter");
  await expect(
    received({
      type: "junior-preview:edit",
      id: "c1",
      comment: edited.comment,
    }),
  ).toBeVisible();
  // × shows while the pointer is over its row.
  await rows.getByRole("listitem").nth(1).hover();
  await rows.getByRole("button", { name: "Remove comment 2" }).click();
  await expect(
    received({ type: "junior-preview:remove", id: "c2" }),
  ).toBeVisible();
  // The page answers with what it holds now.
  await frame.getByRole("button", { name: "Keep the edited comment" }).click();
  await expect(rows.getByRole("listitem")).toHaveCount(1);

  // Comments alone can send.
  const send = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      request.url().endsWith("/messages") &&
      request.url().includes(encodeURIComponent(THREAD_ID)),
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const body: { artifactComments?: unknown } = (await send).postDataJSON();
  expect(body.artifactComments).toEqual({
    artifact: "ingest-latency-a1b2",
    comments: [
      {
        element: "h1",
        text: "Ingest latency",
        source: "artifacts/ingest-latency-a1b2/main.tsx:12",
        comment: edited.comment,
      },
    ],
  });
  await expect(rows).toHaveCount(0);
  await expect(received({ type: "junior-preview:clear" })).toBeVisible();

  // The sent message shows its comment. A click opens the whole row.
  await expect(page.getByText("1 comment on the preview")).toBeVisible();
  // The sent row turns into the stored one, which starts closed. Wait for
  // the mock reply, which comes after it.
  await expect(page.getByText("Mock reply. No agent ran.")).toBeVisible();
  const sent = page
    .getByRole("button", { name: new RegExp(edited.comment) })
    .last();
  await sent.click();
  await expect(sent).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByText("h1 · “Ingest latency” · main.tsx:12"),
  ).toBeVisible();
});

test("a dev preview without the comments script has no Select", async ({
  page,
  dashboard,
}) => {
  const { panel } = await openPreview(
    page,
    dashboard.baseURL,
    "<h1>Ingest latency</h1>",
  );
  await expect(panel.getByRole("button", { name: "Select" })).toHaveCount(0);
});

// The page as a script that restores comments serves it, with a button
// that loads it again, as a full reload does.
const RESTORING_PAGE = PREVIEW_PAGE.replace(
  '{ type: "junior-preview:ready" }',
  '{ type: "junior-preview:ready", restores: true }',
).replace(
  '<button id="edited">',
  '<button onclick="location.reload()">Load again</button>\n<button id="edited">',
);

test("a dev preview or dashboard that loads again gets its comments back", async ({
  page,
  dashboard,
}) => {
  const { frame } = await openPreview(page, dashboard.baseURL, RESTORING_PAGE);
  await frame.getByRole("button", { name: "Comment twice" }).click();
  const rows = page.getByRole("list", { name: "Comments on the preview" });
  await expect(rows.getByRole("listitem")).toHaveCount(2);

  const restore = frame.getByRole("list", { name: "Received" }).getByText(
    JSON.stringify({
      type: "junior-preview:restore",
      comments: [heading, phrase],
    }),
    { exact: true },
  );
  await frame.getByRole("button", { name: "Load again" }).click();
  await expect(restore).toBeVisible();
  await expect(rows.getByRole("listitem")).toHaveCount(2);

  // A reload of the dashboard keeps them too.
  await page.reload();
  await page.getByRole("button", { name: PREVIEW_TITLE }).first().click();
  await expect(restore).toBeVisible();
  await expect(rows.getByRole("listitem")).toHaveCount(2);
});

test("comments on a draft build carry their source line", async ({
  page,
  dashboard,
}) => {
  const previewReads: string[] = [];
  await page.route("**/api/artifacts/*/preview", async (route) => {
    previewReads.push(route.request().url());
    await route.fulfill({ json: { status: "running" } });
  });
  await page.route("**/api/artifacts/*/versions", async (route) => {
    await route.fulfill({
      json: {
        canPublish: false,
        canUnpublish: false,
        draftBuildUrl: `https://${DRAFT_BUILD_HOST}/`,
        draftSavedAt: null,
        publish: null,
        versions: [],
      },
    });
  });
  const { frame, panel } = await openPreview(
    page,
    dashboard.baseURL,
    PREVIEW_PAGE,
  );
  // The draft build serves with no dev preview.
  await expect(panel.getByTitle(PREVIEW_TITLE)).toHaveAttribute(
    "src",
    new RegExp(`host=${DRAFT_BUILD_HOST}`),
  );
  expect(previewReads).toEqual([]);

  // The draft build's page talks to the dashboard from its own host.
  await panel.getByRole("button", { name: "Select" }).click();
  await frame.getByRole("button", { name: "Keep the edited comment" }).click();
  const rows = page.getByRole("list", { name: "Comments on the preview" });
  await expect(rows.getByRole("listitem")).toHaveCount(1);
  const send = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      request.url().endsWith("/messages") &&
      request.url().includes(encodeURIComponent(THREAD_ID)),
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const body: { artifactComments?: unknown } = (await send).postDataJSON();
  expect(body.artifactComments).toEqual({
    artifact: "ingest-latency-a1b2",
    comments: [
      {
        element: "h1",
        text: "Ingest latency",
        source: "artifacts/ingest-latency-a1b2/main.tsx:12",
        comment: edited.comment,
      },
    ],
  });
  await expect(page.getByText("Mock reply. No agent ran.")).toBeVisible();
});
