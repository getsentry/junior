import {
  CONVERSATION_VERSION_HEADER,
  webMessageId,
} from "@sentry/junior/api/schema";
import type {
  ThreadPendingMessage,
  CreateAttachmentUploadBody,
} from "@sentry/junior/api/schema";
import type { Locator, Route } from "@playwright/test";
import { chooseTranscriptView } from "./conversationMenu";
import { expect, test } from "../test";
import {
  openThreadInApp,
  routeThreadVersion,
  withRequestedMailbox,
  waitForOutlineRead,
} from "../harness";
import { pasteText } from "../paste-text";
import { screenshot } from "../screenshot";
import { mockChartPng } from "../../src/mock-reporting/chart-png";
import { mockThreadDetail } from "../mock-reports";

test.describe("new UI", () => {
  test("starts and continues conversations from the dashboard", async ({
    page,
    dashboard,
  }) => {
    const createdConversationId = "local:web:created";
    const createRequests: Array<{
      idempotencyKey: string;
      message: string;
      visibility?: "private" | "public";
      uploadIds?: string[];
    }> = [];
    const continueRequests: Array<{
      idempotencyKey: string;
      message: string;
      uploadIds?: string[];
    }> = [];
    const uploadRequests: CreateAttachmentUploadBody[] = [];
    const uploadedFiles = (idempotencyKey: string | undefined) =>
      uploadRequests
        .filter((upload) => upload.idempotencyKey === idempotencyKey)
        .map((upload) => upload.filename)
        .sort();
    await page.route("**/api/attachment-uploads", async (route) => {
      uploadRequests.push(route.request().postDataJSON());
      await route.fallback();
    });
    let releaseFirstContinue: (() => void) | undefined;
    const firstContinueHeld = new Promise<void>((resolve) => {
      releaseFirstContinue = resolve;
    });
    let releaseFirstCreate: (() => void) | undefined;
    const firstCreateHeld = new Promise<void>((resolve) => {
      releaseFirstCreate = resolve;
    });
    let holdDetailRefresh = false;
    let releaseDetailRefresh: (() => void) | undefined;
    const detailRefreshHeld = new Promise<void>((resolve) => {
      releaseDetailRefresh = resolve;
    });
    await page.route("**/api/threads", async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }
      createRequests.push(route.request().postDataJSON());
      if (createRequests.length === 1) {
        await firstCreateHeld;
        await route.fulfill({
          json: { error: "temporary failure" },
          status: 500,
        });
        return;
      }
      await route.fulfill({
        json: {
          threadId: createdConversationId,
          messageId: "created-message",
          status: "accepted",
        },
      });
    });
    await page.route("**/api/threads/*/messages", async (route) => {
      const body = route.request().postDataJSON() as {
        idempotencyKey: string;
        message: string;
      };
      continueRequests.push(body);
      await firstContinueHeld;
      if (
        body.message === "Continue in Junior" &&
        continueRequests.filter((item) => item.message === "Continue in Junior")
          .length === 1
      ) {
        await route.fulfill({
          json: { error: "temporary failure" },
          status: 500,
        });
        return;
      }
      await route.fulfill({
        json: {
          threadId: "slack:CQA123:1770000000.000100",
          messageId: `continued-message-${continueRequests.length}`,
          status: "accepted",
        },
      });
    });

    await page.goto(`${dashboard.baseURL}/conversations/new`);
    await expect(
      page.getByRole("heading", { name: "What do you need?" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Private" }).click();
    const startComposer = page.getByLabel("Start a thread");
    const imageBase64 = mockChartPng.toString("base64");
    await startComposer.evaluate(
      (element, bytes) => {
        const clipboardData = new DataTransfer();
        clipboardData.items.add(
          new File([new Uint8Array(bytes)], "huge.log", { type: "text/plain" }),
        );
        element.dispatchEvent(
          new ClipboardEvent("paste", {
            bubbles: true,
            cancelable: true,
            clipboardData,
          }),
        );
      },
      250 * 1024 * 1024 + 1,
    );
    await expect(
      page.getByText(
        "huge.log did not fit. Attach up to 10 files, 250 MB each. Files cannot be empty.",
      ),
    ).toBeVisible();
    await page.getByLabel("Choose files").setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("notes"),
    });
    await expect(page.getByText("notes.txt")).toBeVisible();
    await startComposer.click();
    for (const name of ["pasted-text.txt", "pasted-text-2.txt"]) {
      await pasteText(page, "a".repeat(2_500));
      await expect(
        page.getByRole("button", { name: `Remove ${name}` }),
      ).toBeVisible();
    }
    await expect(startComposer).toHaveText("");
    await startComposer.press("Backspace");
    await expect(
      page.getByRole("button", { name: "Remove pasted-text-2.txt" }),
    ).toBeHidden();
    await expect(startComposer).toHaveText("a".repeat(2_500));
    await startComposer.press("Backspace");
    await expect(startComposer).toHaveText("a".repeat(2_499));
    await expect(
      page.getByRole("button", { name: "Remove pasted-text.txt" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Remove pasted-text.txt" }).click();
    await startComposer.fill("");
    await startComposer.evaluate((element, data) => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(
        new File(
          [Uint8Array.from(atob(data), (c) => c.charCodeAt(0))],
          "pasted.png",
          { type: "image/png" },
        ),
      );
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData,
        }),
      );
    }, imageBase64);
    await expect(page.getByRole("img", { name: "pasted.png" })).toBeVisible();
    await screenshot(page, "conversation-file-draft");
    await page.getByRole("button", { name: "Remove pasted.png" }).click();
    await page.getByRole("button", { name: "Remove notes.txt" }).click();
    await expect(
      page.getByRole("button", { name: "Send", exact: true }),
    ).toBeDisabled();
    await startComposer.evaluate(
      (element, { data, padding }) => {
        const clipboardData = new DataTransfer();
        clipboardData.items.add(
          new File(
            [
              Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
              new Uint8Array(padding),
            ],
            "pasted.png",
            { type: "image/png" },
          ),
        );
        clipboardData.items.add(
          new File(["notes"], "notes.txt", { type: "text/plain" }),
        );
        element.dispatchEvent(
          new ClipboardEvent("paste", {
            bubbles: true,
            cancelable: true,
            clipboardData,
          }),
        );
      },
      { data: imageBase64, padding: 4 * 1024 * 1024 },
    );
    await expect(page.getByRole("img", { name: "pasted.png" })).toBeVisible();
    await startComposer.fill("Check the deploy");
    await page.getByRole("button", { name: "Send" }).click();
    await expect.poll(() => createRequests.length).toBe(1);
    const transcriptView = page.getByLabel("Thread transcript");
    await expect(transcriptView.getByText("Check the deploy")).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: "Junior is thinking" }),
    ).toBeVisible();
    await expect(page).toHaveURL(`${dashboard.baseURL}/conversations/new`);
    await expect(startComposer).toBeHidden();
    await expect(startComposer).toHaveText("Check the deploy", {
      useInnerText: true,
    });
    await startComposer.evaluate((element) => {
      element.closest("form")?.requestSubmit();
    });
    expect(createRequests).toHaveLength(1);
    releaseFirstCreate?.();
    await expect(
      page.getByText("Message failed to send. Try again."),
    ).toBeVisible();
    await expect(startComposer).toHaveText("Check the deploy", {
      useInnerText: true,
    });
    await expect(startComposer).toBeFocused();
    await expect(page.getByRole("img", { name: "pasted.png" })).toBeVisible();
    const failedCreateKey = createRequests[0]?.idempotencyKey;
    expect(createRequests[0]?.uploadIds).toHaveLength(2);
    expect(uploadedFiles(failedCreateKey)).toEqual(["notes.txt", "pasted.png"]);
    expect(uploadRequests).toContainEqual(
      expect.objectContaining({
        bytes: mockChartPng.byteLength + 4 * 1024 * 1024,
        contentType: "image/png",
        filename: "pasted.png",
      }),
    );
    expect(createRequests[0]?.message).toBe("Check the deploy");
    expect(createRequests[0]?.visibility).toBe("private");
    expect(failedCreateKey).toBeTruthy();

    let createdDetailReads = 0;
    let releaseCreatedDetail: (() => void) | undefined;
    const createdDetailHeld = new Promise<void>((resolve) => {
      releaseCreatedDetail = resolve;
    });
    await page.route(
      `**/api/threads/${encodeURIComponent(createdConversationId)}*`,
      async (route) => {
        createdDetailReads += 1;
        await createdDetailHeld;
        const detail = await mockThreadDetail(
          route,
          "slack:CQA123:1770003600.000200",
        );
        await route.fulfill({
          json: withRequestedMailbox(route, {
            ...detail,
            threadId: createdConversationId,
            events: [],
            isParticipant: true,
            previousCursor: undefined,
            status: "working",
            turnActive: true,
          }),
        });
      },
    );
    await page.getByRole("button", { name: "Send" }).click();
    await expect.poll(() => createdDetailReads).toBe(1);
    await expect(page).toHaveURL(`${dashboard.baseURL}/conversations/new`);
    await expect(transcriptView.getByText("Check the deploy")).toBeVisible();
    await expect(startComposer).toHaveText("Check the deploy", {
      useInnerText: true,
    });
    releaseCreatedDetail?.();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(createdConversationId)}`,
    );
    await expect(
      page.getByLabel("Thread transcript").getByText("Check the deploy"),
    ).toBeVisible();
    const replyBox = page.getByLabel("Continue this thread");
    await expect(replyBox).toBeFocused();
    await chooseTranscriptView(page, "Event log");
    await chooseTranscriptView(page, "Thread");
    await expect(replyBox).toBeVisible();
    await expect(replyBox).not.toBeFocused();
    expect(createRequests).toHaveLength(2);
    expect(createRequests[1]?.idempotencyKey).toBe(failedCreateKey);
    expect(createRequests[1]?.message).toBe("Check the deploy");
    expect(createRequests[1]?.visibility).toBe("private");
    expect(createRequests[1]?.uploadIds).toHaveLength(2);
    expect(uploadedFiles(failedCreateKey)).toEqual([
      "notes.txt",
      "notes.txt",
      "pasted.png",
      "pasted.png",
    ]);

    const slackConversationId = "slack:CQA123:1770000000.000100";
    await page.route(
      `**/api/threads/${encodeURIComponent(slackConversationId)}*`,
      async (route) => {
        if (holdDetailRefresh) await detailRefreshHeld;
        await route.fulfill({
          json: {
            ...(await mockThreadDetail(route)),
            isParticipant: true,
          },
        });
      },
    );
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(slackConversationId)}`,
    );
    await expect(
      page.getByText(
        "This reply stays in Junior. It will not be posted to Slack.",
      ),
    ).toHaveCount(0);
    const composer = page.getByLabel("Continue this thread");
    await composer.fill("Continue in Junior");
    await page
      .getByRole("button", { name: "Thread details", exact: true })
      .click();
    const details = page.getByRole("complementary", {
      name: "Thread details",
    });
    await expect(details).toBeVisible();
    await expect(composer).toHaveText("Continue in Junior", {
      useInnerText: true,
    });
    const dragFiles = (
      target: Locator,
      type: "dragenter" | "dragleave" | "dragover" | "drop",
    ) =>
      target.evaluate(
        (element, { data, type }) => {
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(
            new File(
              [Uint8Array.from(atob(data), (c) => c.charCodeAt(0))],
              "dropped.png",
              { type: "image/png" },
            ),
          );
          dataTransfer.items.add(new File([], "empty.txt"));
          const event = new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            dataTransfer,
          });
          element.dispatchEvent(event);
          return event.defaultPrevented;
        },
        { data: imageBase64, type },
      );
    const transcript = page.getByLabel("Thread transcript");
    const dropHint = page.getByText("Drop files to attach");
    await dragFiles(transcript, "dragenter");
    await dragFiles(transcript, "dragover");
    await expect(dropHint).toBeVisible();
    await dragFiles(composer, "dragenter");
    await dragFiles(transcript, "dragleave");
    await expect(dropHint).toBeVisible();
    await screenshot(page, "conversation-file-drag");
    expect(await dragFiles(details, "drop")).toBe(true);
    await dragFiles(transcript, "drop");
    await expect(dropHint).toBeHidden();
    await expect(page.getByRole("img", { name: "dropped.png" })).toHaveCount(1);
    await expect(
      page.getByText(
        "empty.txt did not fit. Attach up to 10 files, 250 MB each. Files cannot be empty.",
      ),
    ).toBeVisible();
    await screenshot(page, "conversation-file-reply");
    await page.getByRole("button", { name: "Send" }).click();
    const pending = page.getByLabel("Pending messages");
    await expect(pending.getByText("Continue in Junior")).toBeVisible();
    await expect(pending.getByLabel(/dev@example\.com/)).toBeVisible();
    await expect(composer).toHaveText("", { useInnerText: true });
    await expect.poll(() => continueRequests.length).toBe(1);
    await expect(details).toBeVisible();
    await composer.fill("Second queued message");
    await page.getByRole("button", { name: "Send" }).click();
    const expandQueue = pending.getByRole("button", {
      name: "2 queued messages",
    });
    await expect(expandQueue).toHaveAttribute("aria-expanded", "false");
    await expect(pending.getByText("Second queued message")).toBeHidden();
    await expect.poll(() => continueRequests.length).toBe(2);
    await composer.evaluate((element) => {
      element.closest("form")?.requestSubmit();
    });
    expect(continueRequests).toHaveLength(2);
    releaseFirstContinue?.();
    await expect(pending.getByText("Could not send.")).toBeVisible();
    await expect(expandQueue).toHaveAttribute("aria-expanded", "false");
    await expect(composer).toHaveText("", { useInnerText: true });
    const failedIdempotencyKey = continueRequests[0]?.idempotencyKey;
    expect(continueRequests[0]?.message).toBe("Continue in Junior");
    expect(failedIdempotencyKey).toBeTruthy();

    holdDetailRefresh = true;
    await pending.getByRole("button", { name: "Retry" }).click();
    await expect.poll(() => continueRequests.length).toBe(3);
    expect(continueRequests[2]?.idempotencyKey).toBe(failedIdempotencyKey);
    expect(continueRequests[0]?.uploadIds).toHaveLength(1);
    expect(continueRequests[2]?.uploadIds).toHaveLength(1);
    expect(uploadedFiles(failedIdempotencyKey)).toEqual([
      "dropped.png",
      "dropped.png",
    ]);
    await expect(composer).toHaveText("", { useInnerText: true });
    await expandQueue.click();
    await expect(pending.getByText("Second queued message")).toBeVisible();
    await expect(pending.getByText("Continue in Junior")).toBeVisible();
    releaseDetailRefresh?.();
    await screenshot(page, "conversation-outbox-author");

    await page.reload();
    await expect(page.getByLabel("Continue this thread")).toHaveText("", {
      useInnerText: true,
    });
  });

  test("hands web and external messages from queue to history without gaps", async ({
    page,
    dashboard,
  }) => {
    test.setTimeout(60_000);
    const threadId = "slack:CQA123:1770000000.000100";
    const path = `**/api/threads/${encodeURIComponent(threadId)}`;
    const createdAt = "2026-06-12T00:00:00.000Z";
    const web: ThreadPendingMessage & { text: string } = {
      createdAt,
      receivedAt: createdAt,
      delivery: "defer",
      inboundMessageId: "web-handoff",
      messageId: "web-handoff",
      role: "user",
      source: "web",
      text: "Check the message handoff",
    };
    const external = {
      ...web,
      inboundMessageId: "slack-handoff",
      messageId: "slack-handoff",
      source: "slack",
      text: "A follow-up from Slack",
    } as const;
    let queued: ThreadPendingMessage[] = [];
    let committed: ThreadPendingMessage[] = [];
    let active = false;
    let started = false;
    let detailReads = 0;
    let detailReadsInFlight = 0;
    let releaseAccept!: () => void;
    const accept = new Promise<void>((resolve) => {
      releaseAccept = resolve;
    });
    let releaseHistory!: () => void;
    let historyHeld: Promise<void> | undefined;
    let failCancel = true;
    await page.route(`${path}/queued-messages`, async (route) => {
      if (failCancel) {
        await route.fulfill({
          status: 500,
          json: { error: "temporary failure" },
        });
        return;
      }
      const cancelled = queued.map((message) => message.inboundMessageId);
      queued = [];
      await route.fulfill({
        json: {
          threadId,
          cancelledCount: cancelled.length,
          cancelledInboundMessageIds: cancelled,
        },
      });
    });
    const conversationVersion = () =>
      JSON.stringify([queued, committed, active, started]);
    await routeThreadVersion(page, conversationVersion);
    await page.route(`${path}*`, async (route) => {
      detailReads += 1;
      detailReadsInFlight += 1;
      const mailbox = {
        threadId,
        generatedAt: createdAt,
        messages: queued,
      };
      await historyHeld;
      const detail = await mockThreadDetail(route);
      await route.fulfill({
        headers: { [CONVERSATION_VERSION_HEADER]: conversationVersion() },
        json: {
          ...detail,
          mailbox,
          eventHistory: { status: "available" },
          isParticipant: true,
          status: active ? "working" : "done",
          turnActive: active,
          events: [
            ...detail.events,
            ...committed.map((message, index) => ({
              seq: 1000 + index,
              createdAt,
              data: {
                type: "message",
                messageId: message.messageId,
                role: message.role,
                source: message.source,
                text: message.text,
              },
            })),
            ...(started
              ? [
                  {
                    seq: 1100,
                    createdAt,
                    data: {
                      type: "turn_lifecycle",
                      state: "started",
                      turnId: "handoff-turn",
                      inputMessageIds: [web.messageId],
                    },
                  },
                ]
              : []),
          ],
        },
      });
      detailReadsInFlight -= 1;
    });
    await page.route(`${path}/messages`, async (route) => {
      const body = route.request().postDataJSON();
      web.messageId = await webMessageId({
        threadId,
        idempotencyKey: body.idempotencyKey,
      });
      web.inboundMessageId = web.messageId;
      await accept;
      await route.fulfill({
        json: { threadId, messageId: web.messageId, status: "accepted" },
      });
    });
    await page.addInitScript(() => {
      const state = { sawEmptyTranscript: false };
      Object.assign(window, { transcriptLoad: state });
      const observer = new MutationObserver(() => {
        if (
          document.body?.textContent?.includes(
            "No transcript is available for this thread.",
          )
        ) {
          state.sawEmptyTranscript = true;
        }
      });
      observer.observe(document, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });
    await openThreadInApp(page, dashboard.baseURL, threadId);
    const composer = page.getByLabel("Continue this thread");
    const pending = page.getByLabel("Pending messages");
    const transcript = page.getByLabel("Thread transcript");
    const thinking = page
      .getByRole("status")
      .filter({ hasText: "Junior is thinking" });
    await composer.fill(web.text);
    await composer.evaluate((element, data) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(
        new File(
          [Uint8Array.from(atob(data), (c) => c.charCodeAt(0))],
          "handoff.png",
          { type: "image/png" },
        ),
      );
      element.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer,
        }),
      );
    }, mockChartPng.toString("base64"));
    await expect(page.getByRole("img", { name: "handoff.png" })).toBeVisible();
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(transcript.getByText(web.text)).toBeVisible();
    await expect(
      transcript.getByRole("img", { name: "handoff.png" }),
    ).toBeVisible();
    await expect(pending).toBeHidden();
    await expect(thinking).toBeVisible();

    const waiting = { ...web, text: "Wait behind the first send" };
    const acceptWaiting = async (route: Route) => {
      const body = route.request().postDataJSON();
      waiting.messageId = await webMessageId({
        threadId,
        idempotencyKey: body.idempotencyKey,
      });
      waiting.inboundMessageId = waiting.messageId;
      await route.fulfill({
        json: {
          threadId,
          messageId: waiting.messageId,
          status: "accepted",
        },
      });
    };
    await page.route(`${path}/messages`, acceptWaiting);
    await composer.fill(waiting.text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(pending.getByText(waiting.text)).toBeVisible();
    await expect(transcript.getByText(waiting.text)).toBeHidden();
    await page.unroute(`${path}/messages`, acceptWaiting);
    committed = [waiting];
    await expect(pending).toBeHidden();
    await expect(transcript.getByText(web.text)).toBeVisible();

    await page.evaluate((text) => {
      const samples: number[] = [];
      const check = () => {
        const leaves = [...document.querySelectorAll("p")].filter(
          (node) => node.textContent === text,
        );
        samples.push(leaves.length);
      };
      const observer = new MutationObserver(check);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      Object.assign(window, {
        handoffSamples: samples,
        handoffObserver: observer,
      });
      check();
    }, web.text);

    active = true;
    historyHeld = new Promise<void>((resolve) => {
      releaseHistory = resolve;
    });
    const readsBeforeAccept = detailReads;
    releaseAccept();
    await expect.poll(() => detailReads).toBeGreaterThan(readsBeforeAccept);
    await expect(transcript.getByText(web.text)).toBeVisible();
    await expect(pending).toBeHidden();
    await expect(thinking).toBeVisible();
    releaseHistory();
    historyHeld = undefined;
    queued = [web];
    const readsBeforeQueued = detailReads;
    await expect.poll(() => detailReads).toBeGreaterThan(readsBeforeQueued + 1);
    await expect(transcript.getByText(web.text)).toBeVisible();
    await expect(pending).toBeHidden();
    await expect(thinking).toBeVisible();

    await expect.poll(() => detailReadsInFlight).toBe(0);
    const readsBeforeCommit = detailReads;
    queued = [];
    committed = [waiting, web];
    started = true;
    historyHeld = new Promise<void>((resolve) => {
      releaseHistory = resolve;
    });
    await expect.poll(() => detailReads).toBeGreaterThan(readsBeforeCommit);
    await expect(transcript.getByText(web.text)).toBeVisible();
    await expect(thinking).toBeVisible();
    releaseHistory();
    historyHeld = undefined;
    await expect(thinking).toBeVisible();
    await expect(transcript.getByText(web.text)).toBeVisible();
    await expect(pending).toBeHidden();

    expect(
      await page.evaluate(() => {
        const state = window as typeof window & {
          transcriptLoad: { sawEmptyTranscript: boolean };
        };
        return state.transcriptLoad.sawEmptyTranscript;
      }),
    ).toBe(false);
    const samples = await page.evaluate(() => {
      const state = window as typeof window & {
        handoffSamples: number[];
        handoffObserver: MutationObserver;
      };
      state.handoffObserver.disconnect();
      return state.handoffSamples;
    });
    expect(samples.length).toBeGreaterThan(1);
    expect(samples.every((count) => count === 1)).toBe(true);

    const second = { ...web, text: "Web input before its accept response" };
    let releaseSecondAccept!: () => void;
    const secondAccept = new Promise<void>((resolve) => {
      releaseSecondAccept = resolve;
    });
    await page.route(`${path}/messages`, async (route) => {
      const body = route.request().postDataJSON();
      second.messageId = await webMessageId({
        threadId,
        idempotencyKey: body.idempotencyKey,
      });
      second.inboundMessageId = second.messageId;
      queued = [second];
      await secondAccept;
      await route.fulfill({
        json: {
          threadId,
          messageId: second.messageId,
          status: "accepted",
        },
      });
    });
    await composer.fill(second.text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      pending.getByRole("button", { name: "Delete queued message" }),
    ).toBeVisible();
    await expect(page.getByText(second.text, { exact: true })).toHaveCount(1);
    committed = [waiting, web, second];
    await expect(pending).toBeHidden();
    await expect(page.getByText(second.text, { exact: true })).toHaveCount(1);
    releaseSecondAccept();

    queued = [external];
    await expect(pending.getByText(external.text)).toBeVisible();
    await expect(pending.getByLabel("Slack", { exact: true })).toBeVisible();
    await expect(thinking).toBeVisible();
    committed = [waiting, web, second, external];
    await expect(
      page.getByLabel("Thread transcript").getByText(external.text),
    ).toBeVisible();
    await expect(pending).toBeHidden();

    queued = [];
    active = false;
    await expect(thinking).toBeHidden();
    const idleExternal = {
      ...external,
      messageId: "idle-slack",
      inboundMessageId: "idle-slack",
      text: "Slack wakes an idle conversation",
    };
    queued = [idleExternal];
    await expect(pending.getByText(idleExternal.text)).toBeVisible({
      timeout: 15_000,
    });
    await expect(thinking).toBeHidden();
    await pending
      .getByRole("button", { name: "Delete queued message" })
      .click();
    await expect(
      pending.getByText("Could not delete. Try again."),
    ).toBeVisible();
    failCancel = false;
    await pending
      .getByRole("button", { name: "Could not delete. Try again." })
      .click();
    await expect(pending).toBeHidden();
  });

  test("keeps details closed on a home send after the reader closed them", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    const createdConversationId = "local:web:details-closed";
    let releaseCreate: (() => void) | undefined;
    const createHeld = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    await page.route("**/api/threads", async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }
      await createHeld;
      await route.fulfill({
        json: {
          threadId: createdConversationId,
          messageId: "created-message",
          status: "accepted",
        },
      });
    });
    await page.route(
      `**/api/threads/${encodeURIComponent(createdConversationId)}*`,
      async (route) => {
        const detail = await mockThreadDetail(
          route,
          "slack:CQA123:1770003600.000200",
        );
        await route.fulfill({
          json: withRequestedMailbox(route, {
            ...detail,
            threadId: createdConversationId,
            events: [],
            isParticipant: true,
            previousCursor: undefined,
            status: "working",
            turnActive: true,
          }),
        });
      },
    );
    const details = page.getByRole("complementary", {
      name: "Thread details",
    });

    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("slack:CQA123:1770000000.000100")}`,
    );
    await expect(details).toBeVisible();
    await details.getByRole("button", { name: "Close thread details" }).click();
    await expect(details).toBeHidden();

    await page.goto(`${dashboard.baseURL}/conversations/new`);
    await page.getByLabel("Start a thread").fill("Check the deploy");
    await page.getByRole("button", { name: "Send" }).click();
    const transcript = page.getByLabel("Thread transcript");
    await expect(transcript.getByText("Check the deploy")).toBeVisible();
    await expect(page).toHaveURL(`${dashboard.baseURL}/conversations/new`);
    await expect(details).toBeHidden();
    const outlineRead = waitForOutlineRead(page, createdConversationId);
    releaseCreate?.();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(createdConversationId)}`,
    );
    await expect(transcript.getByText("Check the deploy")).toBeVisible();
    await expect(details).toBeHidden();
    await outlineRead;
  });
});
