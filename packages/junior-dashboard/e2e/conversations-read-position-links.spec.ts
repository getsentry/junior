import { expect, test } from "./test";
import {
  mockReadPositionThread,
  recordPageRequests,
} from "./read-position-fixture";
import { screenshot } from "./screenshot";

const conversationListPath = "/inbox?view=conversations";

test("opens links outside the loaded rows from the page around them", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const mock = await mockReadPositionThread(page, {
    eventCount: 120,
    lastReadSeq: 10,
  });
  mock.pagedDetail = true;
  mock.turnStartSeq = 30;
  const pageRequests = recordPageRequests(page);
  const linked = page.getByRole("complementary", {
    name: "Event details",
    exact: true,
  });
  await page.goto(
    `${dashboard.baseURL}/conversations/${mock.threadId}?event=70`,
  );
  await expect(linked).toContainText("Transcript message 70 ");
  const log = page.getByRole("region", { name: "Thread event log" });
  await expect(
    log.getByRole("button", { name: "Event 70: message", exact: true }),
  ).toBeInViewport();
  await screenshot(page, "conversation-link-opens-around-event");
  expect(
    pageRequests.filter((query) => !/^\?(after|before)=/.test(query)),
  ).toEqual(["?event=70&limit=300"]);

  pageRequests.length = 0;
  await page.goto(
    `${dashboard.baseURL}/conversations/${mock.threadId}?turn=turn-30`,
  );
  await expect(page).toHaveURL(/[?&]event=30(&|$)/);
  await expect(
    log.getByRole("button", { name: "Event 30: turn_lifecycle", exact: true }),
  ).toBeInViewport();
  expect(
    pageRequests.filter((query) => !/^\?(after|before)=/.test(query)),
  ).toEqual(["?turn=turn-30&limit=300"]);

  pageRequests.length = 0;
  await page.goto(
    `${dashboard.baseURL}/conversations/${mock.threadId}?message=message-51`,
  );
  await expect(
    page.getByLabel("Thread transcript").getByText("Transcript message 51 "),
  ).toBeInViewport();
  expect(
    pageRequests.filter((query) => !/^\?(after|before)=/.test(query)),
  ).toEqual(["?message=message-51&limit=300"]);

  await page.goto(
    `${dashboard.baseURL}/conversations/${mock.threadId}?turn=turn-missing`,
  );
  await expect(page).not.toHaveURL(/[?&](turn|event)=/);
  await expect(linked).toBeHidden();
  await mock.pageReadsLanded();
});

test("opens a Message link at the start of its reply", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const mock = await mockReadPositionThread(page, {
    eventCount: 160,
    lastReadSeq: 10,
  });
  mock.pagedDetail = true;
  const transcript = page.getByLabel("Thread transcript");

  mock.taskSeqs = [82, 83];
  await page.goto(
    `${dashboard.baseURL}/conversations/${mock.threadId}?message=message-81`,
  );
  await expect(transcript.getByText("Transcript message 81 ")).toBeInViewport();

  mock.taskSeqs = [];
  mock.tallSeqs = [85];
  await page.goto(
    `${dashboard.baseURL}/conversations/${mock.threadId}?message=message-85`,
  );
  await expect(
    transcript.getByText("Transcript message 85 starts here."),
  ).toBeInViewport();
});

test("opens a link that the cached latest page holds at its row", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const mock = await mockReadPositionThread(page, {
    eventCount: 120,
    lastReadSeq: 10,
  });
  mock.pagedDetail = true;
  const pageRequests = recordPageRequests(page);
  await page.goto(`${dashboard.baseURL}${conversationListPath}`);
  const prefetched = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/threads/${mock.threadId}`,
  );
  await page
    .getByRole("link", { name: /Read position/ })
    .first()
    .hover();
  await prefetched;
  await page.evaluate((url) => {
    history.pushState(null, "", url);
    dispatchEvent(new PopStateEvent("popstate"));
  }, `/conversations/${mock.threadId}?event=100`);
  await expect(
    page.getByRole("complementary", { name: "Event details", exact: true }),
  ).toContainText("Transcript message 100 ");
  await expect(
    page
      .getByRole("region", { name: "Thread event log" })
      .getByRole("button", { name: "Event 100: message", exact: true }),
  ).toBeInViewport();
  expect(pageRequests.filter((query) => query.startsWith("?around="))).toEqual(
    [],
  );
});

test("opens at the latest event when a link at open fails", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const mock = await mockReadPositionThread(page, {
    eventCount: 120,
    lastReadSeq: 119,
  });
  mock.pagedDetail = true;
  await page.goto(`${dashboard.baseURL}${conversationListPath}`);
  const prefetched = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/threads/${mock.threadId}`,
  );
  await page
    .getByRole("link", { name: /Read position/ })
    .first()
    .hover();
  await prefetched;
  await page.evaluate((url) => {
    history.pushState(null, "", url);
    dispatchEvent(new PopStateEvent("popstate"));
  }, `/conversations/${mock.threadId}?turn=turn-missing`);
  await expect(page).not.toHaveURL(/[?&](turn|event)=/);
  await expect(
    page
      .getByRole("region", { name: "Thread event log" })
      .getByRole("button", { name: "Event 119: message", exact: true }),
  ).toBeInViewport();
  await screenshot(page, "conversation-failed-link-opens-at-latest");
});

test("opens a memory outside the loaded rows from the page around it", async ({
  page,
  dashboard,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const mock = await mockReadPositionThread(page, {
    eventCount: 120,
    lastReadSeq: 119,
  });
  mock.pagedDetail = true;
  mock.memoryCaptureSeq = 13;
  const pageRequests = recordPageRequests(page);
  await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`);
  const transcript = page.getByLabel("Thread transcript");
  await expect(transcript.getByText("Transcript message 119 ")).toBeVisible();

  const details = page.getByRole("complementary", {
    name: "Thread details",
    exact: true,
  });
  await details.getByRole("button", { name: /^Memories/ }).click();
  await details
    .getByRole("listitem")
    .filter({ hasText: "Dashboard transcript events should remain" })
    .getByRole("button", { name: "Go to message" })
    .click();
  await expect(transcript.getByText("Transcript message 12 ")).toBeInViewport();
  expect(pageRequests).toEqual(["?event=13&limit=300"]);
  await screenshot(page, "conversation-memory-opens-around-event");
});
