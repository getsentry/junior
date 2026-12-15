import {
  ARTIFACT_SIGN_IN_BLOCKED_MESSAGE,
  THREAD_VERSION_HEADER,
} from "@sentry/junior/api/schema";
import type { Page } from "@playwright/test";

import {
  openThreadInApp,
  requestedThreadIds,
  withRequestedMailbox,
} from "./harness";
import { mobile, desktop } from "./screenshot";
import { expect, test } from "./test";
import { mockThreadDetail } from "./mock-reports";
import { NOW_MS } from "../src/mock-reporting/fixtures";

// The mock Thread's last reply already holds this dev preview card.
const THREAD_ID = "internal:object-cards-qa";
const SLUG = "ingest-latency-a1b2";
const PREVIEW_KEY = `artifact-preview:${SLUG}`;
const PREVIEW_TITLE = "Ingest latency";

/** A saved version of the mock artifact, as the versions endpoint lists it. */
function artifactVersion(sha: string, message: string, published: boolean) {
  return {
    commitSha: sha.repeat(40),
    createdAt: new Date(NOW_MS - 60 * 60_000).toISOString(),
    message,
    published,
    // The published version serves from the published host.
    url: published
      ? `https://${SLUG}.junior-artifacts.test/`
      : `https://${sha.repeat(7)}--${SLUG}.junior-artifacts.test/`,
  };
}

test.use({ controlTimers: true });

/**
 * Open the mock Thread and return a step that posts a new reply, with
 * the dev preview card unless `withCard` is false, as a tool call does while
 * the reader watches.
 */
async function openWithLiveReply(page: Page, baseURL: string, withCard = true) {
  let version = 1;
  let replied = false;
  let versionReads = 0;
  await page.route("**/api/versions*", async (route) => {
    await route.fulfill({
      json: {
        threads: "feed-1",
        inboxItems: "review-1",
        spend: "spend-1",
        threadDetails: Object.fromEntries(
          requestedThreadIds(route).map((id) => [id, `1:${version}`]),
        ),
      },
    });
    versionReads += 1;
  });
  await page.route(
    (url) => url.pathname === `/api/threads/${encodeURIComponent(THREAD_ID)}`,
    async (route) => {
      const report = withRequestedMailbox(route, await mockThreadDetail(route));
      if (replied) {
        report.events.push({
          seq: 100_000,
          createdAt: report.lastSeenAt,
          data: {
            type: "message",
            messageId: "preview-reply",
            role: "assistant",
            text: "The dev server is up.",
            cards: withCard
              ? [{ kind: "object", plugin: "junior", key: PREVIEW_KEY }]
              : [],
          },
        });
      }
      await route.fulfill({
        headers: { [THREAD_VERSION_HEADER]: `1:${version}` },
        json: report,
      });
    },
  );
  // Opened in the app, so the page reads the detail through the route.
  await openThreadInApp(page, baseURL, THREAD_ID);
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
  // Junior works on it right then, so it opens to edit.
  await expect(page).toHaveURL(/[?&]edit=1/);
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
  await openThreadInApp(page, dashboard.baseURL, THREAD_ID);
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
  await openThreadInApp(page, dashboard.baseURL, THREAD_ID);
  const details = page.getByRole("complementary", {
    name: "Thread details",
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

/**
 * Serve a stopped preview's status, and start it as `start` says.
 * Returns the routes' state, which a spec moves between steps.
 */
async function routePreviewStatus(
  page: Page,
  start: "starting" | "unavailable",
) {
  const state = { status: "stopped", starts: 0 };
  await page.route("**/api/artifacts/*/preview", async (route) => {
    await route.fulfill({ json: { status: state.status } });
  });
  await page.route("**/api/artifacts/*/preview/start", async (route) => {
    state.starts += 1;
    await route.fulfill({ json: { status: start } });
  });
  return state;
}

async function openStoppedPreview(page: Page, baseURL: string) {
  await page.setViewportSize(desktop);
  await openThreadInApp(page, baseURL, THREAD_ID);
  await page.getByRole("button", { name: PREVIEW_TITLE }).first().click();
  const panel = page.getByRole("complementary", { name: "Dev preview" });
  await expect(panel.getByText("Getting it ready to edit")).toBeVisible();
  // Nothing to open in a new tab while it does not run.
  await expect(
    panel.getByRole("link", { name: "Open in a new tab" }),
  ).toHaveCount(0);
  return panel;
}

test("a stopped dev preview starts again when it opens", async ({
  page,
  dashboard,
}) => {
  const state = await routePreviewStatus(page, "starting");
  const panel = await openStoppedPreview(page, dashboard.baseURL);
  await expect.poll(() => state.starts).toBe(1);
  state.status = "running";
  await page.clock.runFor(2_000);
  await expect(panel.getByTitle(PREVIEW_TITLE)).toBeVisible();
  await expect(
    panel.getByRole("link", { name: "Open in a new tab" }),
  ).toBeVisible();
});

test("a dev preview that exits while it starts offers Try again", async ({
  page,
  dashboard,
}) => {
  const state = await routePreviewStatus(page, "starting");
  const panel = await openStoppedPreview(page, dashboard.baseURL);
  await expect.poll(() => state.starts).toBe(1);
  // Still stopped after the start: its dev server exited.
  await page.clock.runFor(2_000);
  await expect(panel.getByText("The preview didn't open")).toBeVisible();
  state.status = "running";
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel.getByTitle(PREVIEW_TITLE)).toBeVisible();
});

test("a dev preview that only Junior can open asks Junior", async ({
  page,
  dashboard,
}) => {
  const state = await routePreviewStatus(page, "unavailable");
  const send = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      request.url().endsWith(`/${encodeURIComponent(THREAD_ID)}/messages`),
  );
  const panel = await openStoppedPreview(page, dashboard.baseURL);
  const body: { message?: string } = (await send).postDataJSON();
  expect(body.message).toBe(
    "Open the dev preview of artifact ingest-latency-a1b2 again.",
  );
  // Junior's Turn has not opened it yet, so the panel keeps waiting.
  await page.clock.runFor(2_000);
  await expect(panel.getByText("Getting it ready to edit")).toBeVisible();
  state.status = "running";
  await page.clock.runFor(2_000);
  await expect(panel.getByTitle(PREVIEW_TITLE)).toBeVisible();
});

test("the URL names the open dev preview, so a link opens it", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize(desktop);
  await openThreadInApp(
    page,
    dashboard.baseURL,
    THREAD_ID,
    "?preview=ingest-latency-a1b2",
  );
  const panel = page.getByRole("complementary", { name: "Dev preview" });
  await expect(panel.getByTitle(PREVIEW_TITLE)).toBeVisible();
  await panel.getByRole("button", { name: "Close dev preview" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page).not.toHaveURL(/preview=/);
  await page.getByRole("button", { name: PREVIEW_TITLE }).first().click();
  await expect(page).toHaveURL(/[?&]preview=ingest-latency-a1b2/);
  await expect(panel.getByTitle(PREVIEW_TITLE)).toBeVisible();
});

test("an artifact opens live, and Edit opens its draft", async ({
  page,
  dashboard,
}) => {
  const state: {
    draftSavedAt: string | null;
    publish: { error: string | null; status: string; updatedAt: string } | null;
    versions: ReturnType<typeof artifactVersion>[];
  } = {
    draftSavedAt: null,
    publish: null,
    versions: [
      artifactVersion("b", "Add the stage timings chart", true),
      artifactVersion("a", "First draft", false),
    ],
  };
  const changes: string[] = [];
  await page.route("**/api/artifacts/*/versions", async (route) => {
    await route.fulfill({
      json: {
        canPublish: true,
        canUnpublish: true,
        draftBuildUrl: null,
        ...state,
      },
    });
  });
  await page.route("**/api/artifacts/*/versions/*/publish", async (route) => {
    const sha = new URL(route.request().url()).pathname.split("/").at(-2)!;
    changes.push(`publish ${sha.slice(0, 1)}`);
    state.versions = state.versions.map((row) => ({
      ...row,
      published: row.commitSha === sha,
    }));
    await route.fulfill({ json: { publishedCommitSha: sha } });
  });
  await page.route("**/api/artifacts/*/unpublish", async (route) => {
    changes.push("unpublish");
    state.versions = state.versions.map((row) => ({
      ...row,
      published: false,
    }));
    await route.fulfill({ json: { publishedCommitSha: null } });
  });
  const previewReads: string[] = [];
  await page.route("**/api/artifacts/*/preview", async (route) => {
    previewReads.push(route.request().url());
    await route.fulfill({ json: { status: "running" } });
  });
  await page.setViewportSize(desktop);
  await openThreadInApp(page, dashboard.baseURL, THREAD_ID);
  await page.getByRole("button", { name: PREVIEW_TITLE }).first().click();
  const panel = page.getByRole("complementary", { name: "Dev preview" });
  const frame = panel.getByTitle(PREVIEW_TITLE);

  // It opens on what people see, and starts nothing.
  await expect(frame).toHaveAttribute("src", new RegExp(`host=${SLUG}\\.`));
  await expect(panel.getByText(/Live · updated/)).toBeVisible();
  expect(previewReads).toEqual([]);

  // Edit opens the draft, and Done goes back to the live version.
  await panel.getByRole("button", { name: "Edit" }).click();
  await expect(page).toHaveURL(/[?&]edit=1/);
  await expect(frame).toHaveAttribute("src", /host=dev--/);
  await expect(panel.getByText("· no unpublished changes")).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "Publish", exact: true }),
  ).toBeDisabled();
  await panel.getByRole("button", { name: "Done" }).click();
  await expect(frame).toHaveAttribute("src", new RegExp(`host=${SLUG}\\.`));

  // History shows an older version, which can go live again.
  await panel.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: /^First draft/ }).click();
  await expect(frame).toHaveAttribute(
    "src",
    new RegExp(`host=aaaaaaa--${SLUG}`),
  );
  await expect(
    panel.getByText(/You're looking at the version from/),
  ).toBeVisible();
  await panel.getByRole("button", { name: "Publish this version" }).click();
  await expect(panel.getByText(/Live · updated/)).toBeVisible();

  // Unpublished, it has no live version, so it opens to edit. A Turn
  // saved changes meanwhile.
  state.draftSavedAt = new Date(NOW_MS - 60_000).toISOString();
  await panel.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: "Unpublish" }).click();
  await expect(panel.getByText(/· unpublished changes saved/)).toBeVisible();
  await expect(frame).toHaveAttribute("src", /host=dev--/);
  expect(changes).toEqual(["publish a", "unpublish"]);

  // Publish runs on the server, and the panel follows it until it ends.
  await page.route("**/api/artifacts/*/publish", async (route) => {
    changes.push("publish changes");
    state.publish = {
      error: null,
      status: "queued",
      updatedAt: new Date(NOW_MS).toISOString(),
    };
    await route.fulfill({ json: state.publish });
  });
  await panel.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(
    panel.getByRole("button", { name: "Publishing…" }),
  ).toBeDisabled();
  expect(changes).toEqual(["publish a", "unpublish", "publish changes"]);
  state.publish = {
    error:
      "The changes didn't pass the checks, so nothing was published. Ask Junior to fix them.",
    status: "failed",
    updatedAt: new Date(NOW_MS).toISOString(),
  };
  await page.clock.runFor(2_000);
  await expect(panel.getByRole("alert")).toHaveText(state.publish.error!);
  await expect(
    panel.getByRole("button", { name: "Publish", exact: true }),
  ).toBeEnabled();
});

test("Publish while Junior works asks first", async ({ page, dashboard }) => {
  const publishes: string[] = [];
  let publish: { error: null; status: string; updatedAt: string } | null = null;
  await page.route("**/api/artifacts/*/versions", async (route) => {
    await route.fulfill({
      json: {
        canPublish: true,
        canUnpublish: true,
        draftBuildUrl: null,
        draftSavedAt: new Date(NOW_MS - 60_000).toISOString(),
        publish,
        versions: [],
      },
    });
  });
  await page.route("**/api/artifacts/*/publish", async (route) => {
    publishes.push(route.request().method());
    publish = {
      error: null,
      status: "queued",
      updatedAt: new Date(NOW_MS).toISOString(),
    };
    await route.fulfill({ json: publish });
  });
  await page.route(
    (url) => url.pathname === `/api/threads/${encodeURIComponent(THREAD_ID)}`,
    async (route) => {
      const detail = await mockThreadDetail(route);
      await route.fulfill({
        json: withRequestedMailbox(route, {
          ...detail,
          status: "working",
          turnActive: true,
        }),
      });
    },
  );
  await page.setViewportSize(desktop);
  await openThreadInApp(page, dashboard.baseURL, THREAD_ID);
  await page.getByRole("button", { name: PREVIEW_TITLE }).first().click();
  const panel = page.getByRole("complementary", { name: "Dev preview" });
  const publishButton = panel.getByRole("button", {
    name: "Publish",
    exact: true,
  });

  // It has no live version, so it opens to edit. Junior may still be
  // changing it, so Publish asks first.
  await publishButton.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("includes only the changes saved");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(publishes).toEqual([]);
  await publishButton.click();
  await dialog.getByRole("button", { name: "Publish now" }).click();
  await expect(
    panel.getByRole("button", { name: "Publishing…" }),
  ).toBeDisabled();
  expect(publishes).toEqual(["POST"]);
});

// Stands in for a draft build's page with the comments script. It lists
// what the dashboard posts, reports a scroll on a click, and answers a
// scroll-to once its `/scrolled` read returns.
const DRAFT_BUILD_PAGE = `<!doctype html><h1>Draft build</h1>
<button id="down">Scroll down</button>
<ul aria-label="Received"></ul>
<script>
const post = (message) => parent.postMessage(message, "*");
down.onclick = () => post({ type: "junior-preview:scroll", y: 640 });
addEventListener("message", async (event) => {
  const item = document.createElement("li");
  item.textContent = JSON.stringify(event.data);
  document.querySelector("ul").append(item);
  if (event.data.type !== "junior-preview:scroll-to") return;
  await fetch("/scrolled");
  post({ type: "junior-preview:scrolled" });
});
post({ type: "junior-preview:ready", restores: true });
</script>`;

test("edit swaps to a newer draft build in place, at the same scroll", async ({
  page,
  dashboard,
}) => {
  let draftBuild = "aaaaaaa";
  await page.route("**/api/artifacts/*/versions", async (route) => {
    await route.fulfill({
      json: {
        canPublish: true,
        canUnpublish: true,
        draftBuildUrl: `https://${draftBuild}--${SLUG}.junior-artifacts.test/`,
        draftSavedAt: null,
        publish: null,
        versions: [],
      },
    });
  });
  const previewReads: string[] = [];
  await page.route("**/api/artifacts/*/preview", async (route) => {
    previewReads.push(route.request().url());
    await route.fulfill({ json: { status: "running" } });
  });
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
  let answerScroll = () => {};
  const scrolled = new Promise<void>((resolve) => {
    answerScroll = resolve;
  });
  await page.route(
    (url) => url.hostname.endsWith(".junior-artifacts.test"),
    async (route) => {
      if (new URL(route.request().url()).pathname === "/scrolled") {
        await scrolled;
        await route.fulfill({ body: "" });
        return;
      }
      await route.fulfill({ body: DRAFT_BUILD_PAGE, contentType: "text/html" });
    },
  );
  await page.setViewportSize(desktop);
  const reply = await openWithLiveReply(page, dashboard.baseURL, false);
  await page.getByRole("button", { name: PREVIEW_TITLE }).first().click();
  const panel = page.getByRole("complementary", { name: "Dev preview" });
  const frame = panel.getByTitle(PREVIEW_TITLE);
  await expect(frame).toHaveAttribute(
    "src",
    new RegExp(`host=aaaaaaa--${SLUG}`),
  );
  await frame
    .contentFrame()
    .getByRole("button", { name: "Scroll down" })
    .click();

  // A newer build loads behind the shown one, at the reader's place.
  draftBuild = "bbbbbbb";
  const askedToScroll = page.waitForRequest(
    (request) =>
      request.url() ===
      `https://bbbbbbb--${SLUG}.junior-artifacts.test/scrolled`,
  );
  await reply();
  await askedToScroll;
  await expect(frame).toHaveAttribute(
    "src",
    new RegExp(`host=aaaaaaa--${SLUG}`),
  );

  // It shows once its page is there.
  answerScroll();
  await expect(frame).toHaveAttribute(
    "src",
    new RegExp(`host=bbbbbbb--${SLUG}`),
  );
  await expect(panel.getByTitle(PREVIEW_TITLE)).toHaveCount(1);
  await expect(
    frame
      .contentFrame()
      .getByRole("list", { name: "Received" })
      .getByText(JSON.stringify({ type: "junior-preview:scroll-to", y: 640 })),
  ).toBeVisible();
  expect(previewReads).toEqual([]);
});

test("a version that Junior publishes loads in the open panel", async ({
  page,
  dashboard,
}) => {
  let versions = [artifactVersion("a", "First draft", true)];
  await page.route("**/api/artifacts/*/versions", async (route) => {
    await route.fulfill({
      json: {
        canPublish: true,
        canUnpublish: true,
        draftBuildUrl: null,
        draftSavedAt: null,
        publish: null,
        versions,
      },
    });
  });
  await page.setViewportSize(desktop);
  const reply = await openWithLiveReply(page, dashboard.baseURL, false);
  await page.getByRole("button", { name: PREVIEW_TITLE }).first().click();
  const panel = page.getByRole("complementary", { name: "Dev preview" });
  const frame = panel.getByTitle(PREVIEW_TITLE);
  await expect(frame).toHaveAttribute("src", new RegExp(`host=${SLUG}\\.`));

  // Junior publishes b at the same URL, and its reply moves the
  // Thread. The frame loads the page again.
  versions = [
    artifactVersion("b", "Add the stage timings chart", true),
    artifactVersion("a", "First draft", false),
  ];
  const reload = page.waitForRequest(
    (request) =>
      request.frame() !== page.mainFrame() &&
      request.url().includes(`/_junior/artifacts/open?host=${SLUG}.`),
  );
  await reply();
  await reload;
});

test("a frame that cannot sign in offers a new tab", async ({
  page,
  dashboard,
}) => {
  const origin = "https://dev--ingest-latency-a1b2.junior-artifacts.dev";
  await page.route(
    (url) => url.pathname === "/_junior/artifacts/open",
    (route) =>
      // A routed redirect skips the routes, so the page moves itself.
      route.fulfill({
        body: `<script>location.replace("${origin}/")</script>`,
        contentType: "text/html",
      }),
  );
  // Stands in for the sign-in check page of a browser that dropped the
  // artifact host's cookie.
  await page.route(
    (url) => url.origin === origin,
    (route) =>
      route.fulfill({
        body: `<script>parent.postMessage({ type: "${ARTIFACT_SIGN_IN_BLOCKED_MESSAGE}" }, "*")</script>`,
        contentType: "text/html",
      }),
  );
  await page.setViewportSize(desktop);
  await openThreadInApp(page, dashboard.baseURL, THREAD_ID);
  await page.getByRole("button", { name: PREVIEW_TITLE }).first().click();
  const panel = page.getByRole("complementary", { name: "Dev preview" });
  await expect(panel.getByText("Open the preview in a new tab")).toBeVisible();
  await expect(
    panel.getByRole("status").getByRole("link", { name: "Open in a new tab" }),
  ).toHaveAttribute("href", `${origin}/`);
  await expect(panel.getByTitle(PREVIEW_TITLE)).toHaveCount(0);
});
