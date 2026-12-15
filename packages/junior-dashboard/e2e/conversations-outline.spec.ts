import { expect, test } from "./test";
import { desktop } from "./screenshot";
import {
  EVENT_COUNT,
  MAX_MOUNTED_ROWS,
  MEMORY_CAPTURE_SEQ,
  mockLongThread,
  mountedRows,
  row,
  scrollbarHidden,
  recordRowMarks,
} from "./long-transcript-fixture";

test("jumps to a far message from the outline", async ({ page, dashboard }) => {
  await page.setViewportSize(desktop);
  const mock = await mockLongThread(page, {
    lastReadSeq: EVENT_COUNT - 1,
    paged: true,
  });
  await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`);
  const transcript = page.getByLabel("Thread transcript");
  const outline = page.getByRole("navigation", {
    name: "Thread outline",
  });
  await expect(
    transcript.getByText(`Transcript message ${EVENT_COUNT - 1} `),
  ).toBeInViewport();
  await expect(outline.getByRole("button")).toHaveCount(EVENT_COUNT / 2 - 1);
  await expect(row(transcript, 1_234)).toHaveCount(0);
  expect(await scrollbarHidden(transcript)).toBe(false);
  await expect(outline).toHaveAttribute("data-side", "left");
  await expect(outline.locator("button[data-in-view]")).toHaveCount(0);
  const active = outline.getByRole("button", {
    name: "Transcript message 1992 with",
  });
  await expect(active).toHaveAttribute("aria-current", "location");
  await expect(active).toBeInViewport();

  const item = outline.getByRole("button", {
    name: "Transcript message 1234 with",
  });
  await item.hover();
  await expect(
    page.locator('[data-slot="message-outline-preview-description"]'),
  ).toHaveText(/^Transcript message 1235 /);
  await expect(
    page.locator('[data-slot="message-outline-preview-meta"]'),
  ).toHaveText(/^Andrew Asker · /);
  await expect.poll(() => mock.pageRequests).toContain("?event=1234&limit=300");
  const requests = mock.pageRequests.length;
  await item.click();
  await expect(row(transcript, 1_234)).toBeInViewport({ ratio: 1 });
  await expect(row(transcript, 1_233)).not.toBeInViewport({ ratio: 0.5 });
  await expect(item).toHaveAttribute("aria-current", "location");
  expect(await mountedRows(transcript)).toBeLessThanOrEqual(MAX_MOUNTED_ROWS);
  expect(mock.pageRequests).toHaveLength(requests);
});

test("scrolls with the outline instead of the scrollbar", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize({ height: 900, width: 1920 });
  const mock = await mockLongThread(page, {
    lastReadSeq: EVENT_COUNT - 1,
    paged: true,
  });
  await page.goto(`${dashboard.baseURL}/settings#scroll-conversations-with`);
  await page.getByRole("radio", { name: "Outline" }).click();
  await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`);
  const transcript = page.getByLabel("Thread transcript");
  const outline = page.getByRole("navigation", {
    name: "Thread outline",
  });
  await expect(outline.getByRole("button")).toHaveCount(EVENT_COUNT / 2 - 1);
  await expect.poll(() => scrollbarHidden(transcript)).toBe(true);
  await expect(outline).toHaveAttribute("data-side", "right");
  const thumb = outline.locator("button[data-in-view]");
  await expect(thumb.first()).toHaveAttribute("aria-current", "location");

  const before = await transcript.evaluate((element) => element.scrollTop);
  await transcript.hover();
  await page.mouse.wheel(0, -600);
  await expect
    .poll(() => transcript.evaluate((element) => element.scrollTop))
    .toBeLessThan(before);

  const active = outline.locator("button[aria-current]");
  const startSeq = Number(
    /message (\d+) /.exec((await active.getAttribute("aria-label"))!)![1],
  );
  const target = outline.getByRole("button", {
    name: `Transcript message ${startSeq - 100} with`,
  });
  await active.dragTo(target, { steps: 20 });
  await expect(target).toHaveAttribute("aria-current", "location");
  await expect(row(transcript, startSeq - 100)).toBeInViewport();
  expect(await mountedRows(transcript)).toBeLessThanOrEqual(MAX_MOUNTED_ROWS);

  await target.hover();
  await page.mouse.down();
  await row(transcript, startSeq - 100).hover();
  await page.mouse.up();
  await outline
    .getByRole("button", { name: `Transcript message ${startSeq - 60} with` })
    .hover();
  await expect(target).toHaveAttribute("aria-current", "location");
  await expect(row(transcript, startSeq - 100)).toBeInViewport();

  const inView = await thumb.count();
  await page.setViewportSize({ height: 600, width: 1920 });
  await expect.poll(() => thumb.count()).toBeLessThan(inView);

  await page.setViewportSize({ height: 900, width: 700 });
  await expect(outline).toBeHidden();
  await expect.poll(() => scrollbarHidden(transcript)).toBe(false);
});

test("shows a far message at once while its page loads", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize({ height: 900, width: 1920 });
  const mock = await mockLongThread(page, {
    lastReadSeq: EVENT_COUNT - 1,
    paged: true,
  });
  await page.goto(`${dashboard.baseURL}/settings#scroll-conversations-with`);
  await page.getByRole("radio", { name: "Outline" }).click();
  await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`);
  const transcript = page.getByLabel("Thread transcript");
  const outline = page.getByRole("navigation", {
    name: "Thread outline",
  });
  await expect(outline).toHaveAttribute("data-replaces-scrollbar", "");
  let landReads!: () => void;
  mock.holdReads = new Promise((resolve) => {
    landReads = resolve;
  });

  const item = outline.getByRole("button", {
    name: "Transcript message 400 with",
  });
  await item.click();
  const standIn = page.locator('[data-outline-stand-in="400"]');
  await expect(standIn).toBeVisible();
  await expect(standIn).toContainText("Transcript message 400 ");
  await expect(standIn).toContainText("Transcript message 401 ");
  await expect(item).toHaveAttribute("aria-current", "location");
  await expect(row(transcript, 400)).toHaveCount(0);
  await expect.poll(() => mock.pageRequests).toContain("?event=400&limit=300");

  landReads();
  await expect(row(transcript, 400)).toBeInViewport({ ratio: 1 });
  await expect(row(transcript, 399)).not.toBeInViewport({ ratio: 0.5 });
  await expect(standIn).toHaveCount(0);
  await expect(item).toHaveAttribute("aria-current", "location");

  let landNextReads = () => {};
  mock.holdReads = new Promise((resolve) => {
    landNextReads = resolve;
  });
  await outline
    .getByRole("button", { name: "Transcript message 800 with" })
    .click();
  const nextStandIn = page.locator('[data-outline-stand-in="800"]');
  await nextStandIn.hover();
  await page.mouse.wheel(0, -400);
  await expect(nextStandIn).toHaveCount(0);
  landNextReads();
  await mock.pageReadsLanded();
});

test("holds read events, so a near jump reads only the events it lacks", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize(desktop);
  const rowMarks = await recordRowMarks(page);
  const mock = await mockLongThread(page, {
    lastReadSeq: EVENT_COUNT - 1,
    paged: true,
  });
  await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`);
  const transcript = page.getByLabel("Thread transcript");
  const outline = page.getByRole("navigation", {
    name: "Thread outline",
  });
  await expect(
    transcript.getByText(`Transcript message ${EVENT_COUNT - 1} `),
  ).toBeInViewport();
  const pickOutlineItem = async (from: number, seq: number) => {
    const active = outline.getByRole("button", {
      name: `Transcript message ${from} with`,
    });
    await expect(active).toHaveAttribute("aria-current", "location");
    await expect(active).toBeInViewport();
    const item = outline.getByRole("button", {
      name: `Transcript message ${seq} with`,
    });
    await item.hover();
    await expect(
      page.locator('[data-slot="message-outline-preview-title"]'),
    ).toHaveText(new RegExp(`^Transcript message ${seq} `));
    await item.click();
  };

  await pickOutlineItem(1992, 400);
  await expect(row(transcript, 400)).toBeInViewport({ ratio: 1 });
  await expect.poll(rowMarks).toContain(400);
  await expect(row(transcript, 400)).not.toHaveAttribute("data-highlighted");
  const held = (seq: number) =>
    mock.pageRanges.some(([from, to]) => from <= seq && seq <= to);
  expect(held(251) && held(550)).toBe(true);

  for (const [from, seq] of [
    [400, 600],
    [600, 420],
  ] as const) {
    await pickOutlineItem(from, seq);
    await expect(row(transcript, seq)).toBeInViewport({ ratio: 1 });
    await expect.poll(rowMarks).toContain(seq);
  }
  const served = new Set<number>();
  for (const [from, to] of mock.pageRanges) {
    for (let seq = from; seq <= to; seq++) {
      expect(served.has(seq), `seq ${seq} read twice`).toBe(false);
      served.add(seq);
    }
  }
  expect(mock.pageRequests.some((search) => search.startsWith("?after="))).toBe(
    true,
  );
});

test("drags the outline through messages whose pages load slowly", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize({ height: 900, width: 1920 });
  const mock = await mockLongThread(page, {
    lastReadSeq: EVENT_COUNT - 1,
    paged: true,
    personEvery: 25,
  });
  mock.readDelayMs = 500;
  await page.goto(`${dashboard.baseURL}/settings#scroll-conversations-with`);
  await page.getByRole("radio", { name: "Outline" }).click();
  await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`);
  const outline = page.getByRole("navigation", {
    name: "Thread outline",
  });
  const outlineItem = (seq: number) =>
    outline.getByRole("button", { name: `Transcript message ${seq} with` });
  const active = outline.locator("button[aria-current]");
  const activeSeq = async () =>
    Number(
      /message (\d+) /.exec((await active.getAttribute("aria-label"))!)![1],
    );
  const previewTitle = page.locator(
    '[data-slot="message-outline-preview-title"]',
  );
  await expect(outline.getByRole("button")).toHaveCount(EVENT_COUNT / 25 - 1);
  await expect(outline).toHaveAttribute("data-replaces-scrollbar", "");
  const startSeq = await activeSeq();
  const requests = mock.pageRequests.length;
  let landReads!: () => void;
  mock.holdReads = new Promise((resolve) => {
    landReads = resolve;
  });

  await active.hover();
  await page.mouse.down();
  for (let seq = startSeq - 25; seq >= startSeq - 1_000; seq -= 25) {
    if (seq === MEMORY_CAPTURE_SEQ) continue;
    await outlineItem(seq).hover();
    await expect(previewTitle).toHaveText(
      new RegExp(`^Transcript message ${seq} `),
    );
    await expect(
      page
        .locator(`[data-outline-stand-in="${seq}"]`)
        .or(row(page.getByLabel("Thread transcript"), seq)),
    ).toBeVisible();
    await expect.poll(activeSeq).toBe(seq);
  }
  expect(mock.pageRequests.length - requests).toBeLessThanOrEqual(1);
  landReads();
  await page.mouse.up();
  await expect(outlineItem(startSeq - 1_000)).toHaveAttribute(
    "aria-current",
    "location",
  );
  await expect(
    page
      .getByLabel("Thread transcript")
      .locator(`[data-transcript-seq="${startSeq - 1_000}"]`),
  ).toBeInViewport();
});

test("points at the outline item under a still pointer while the list scrolls", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize({ height: 900, width: 1920 });
  const mock = await mockLongThread(page, {
    lastReadSeq: EVENT_COUNT - 1,
    paged: true,
  });
  await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`);
  const outline = page.getByRole("navigation", {
    name: "Thread outline",
  });
  await expect(outline.getByRole("button")).toHaveCount(EVENT_COUNT / 2 - 1);
  await expect(outline.locator("button[aria-current]")).toBeInViewport();
  await outline.getByRole("list").hover({ position: { x: 4, y: 200 } });
  const pointed = outline.locator("button[data-highlighted]");
  const title = page.locator('[data-slot="message-outline-preview-title"]');
  const before = (await pointed.getAttribute("aria-label"))!;
  await expect(title).toHaveText(before);

  await page.mouse.wheel(0, -400);
  await expect(pointed).not.toHaveAttribute("aria-label", before);
  await expect(title).toHaveText((await pointed.getAttribute("aria-label"))!);
});

test("points at the outline item under the pointer with a larger font size", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize({ height: 900, width: 2560 });
  const mock = await mockLongThread(page, {
    lastReadSeq: EVENT_COUNT - 1,
    paged: true,
  });
  await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`);
  await page.addStyleTag({ content: "html { font-size: 20px; }" });
  const outline = page.getByRole("navigation", {
    name: "Thread outline",
  });
  await expect(outline.getByRole("button")).toHaveCount(EVENT_COUNT / 2 - 1);
  const item = outline.getByRole("button", {
    name: "Transcript message 1990 with",
  });
  await item.hover();
  await expect(
    page.locator('[data-slot="message-outline-preview-title"]'),
  ).toHaveText((await item.getAttribute("aria-label"))!);
});
