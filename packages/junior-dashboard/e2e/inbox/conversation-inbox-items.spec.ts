import {
  answered,
  threadId,
  threadQuestions,
  migration,
  mockInboxItems,
  rollout,
} from "./inbox-fixture";
import { desktop, screenshot } from "../screenshot";
import { expect, test } from "../test";
import { mockThreadDetail } from "../mock-reports";
import { expectQuestionsPillHidden } from "../askSheet";

test.describe("new UI", () => {
  test("inbox item changes show as rows, not as context for other items", async ({
    dashboard,
    page,
  }) => {
    await mockInboxItems(page);
    const takeText = `Dashboard User took inbox item "${answered.title}".`;
    const answerText = `Dashboard User answered inbox item "${answered.title}".`;
    await page.route(
      `**/api/threads/${encodeURIComponent(threadId)}*`,
      async (route) => {
        const detail = await mockThreadDetail(route);
        const askedAt = Date.parse(rollout.createdAt);
        const change = (
          seq: number,
          kind: "submitted" | "taken",
          text: string,
        ) => ({
          seq,
          createdAt: new Date(askedAt + seq - 99_990).toISOString(),
          data: {
            type: "message",
            messageId: `${kind}-initech`,
            reviewItemChanges: [{ kind, reviewItemId: answered.id }],
            role: "user",
            source: "web",
            text,
          },
        });
        const relayText = `Someone took inbox item "${rollout.title}".`;
        const eventBatch = {
          seq: 100_002,
          createdAt: new Date(askedAt + 12).toISOString(),
          data: {
            type: "message",
            messageId: "event-batch",
            eventType: "pull_request.checks.failed",
            events: [
              {
                eventType: "pull_request.checks.failed",
                trustedSummary: "CI failed on run 7.",
              },
            ],
            reviewItemChanges: [{ kind: "taken", reviewItemId: rollout.id }],
            role: "user",
            text: `CI failed on run 7.\n\n${relayText}`,
            trustedSummary: "CI failed on run 7.",
          },
        };
        const before = (detail.events as { createdAt: string }[]).filter(
          (event) => Date.parse(event.createdAt) <= askedAt,
        );
        const asks = {
          seq: 99_999,
          createdAt: rollout.createdAt,
          data: {
            type: "tool_calls",
            calls: [answered, rollout].map((item) => ({
              name: "addInboxItem",
              output: { item: { id: item.id } },
              status: "completed",
              toolCallId: `add-${item.id}`,
            })),
          },
        };
        await route.fulfill({
          json: {
            ...detail,
            events: [
              ...before,
              asks,
              change(100_000, "taken", takeText),
              change(100_001, "submitted", answerText),
              eventBatch,
            ],
          },
        });
      },
    );

    await page.route(
      `**/api/threads/${encodeURIComponent(threadId)}/questions?*`,
      (route) =>
        route.fulfill({
          json: threadQuestions(route, [
            rollout,
            { ...answered, owner: rollout.owner },
          ]),
        }),
    );

    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(threadId)}`,
    );
    const take = page.getByRole("region", { name: `Took ${answered.title}` });
    const answer = page.getByRole("region", {
      name: `Answered ${answered.title}`,
    });
    await expect(answer.getByText("MIT license, no change.")).toBeVisible();
    await expect(take).toBeVisible();
    await expect(take.getByText("MIT license, no change.")).toHaveCount(0);
    await expect(take.getByText("Done")).toHaveCount(0);
    await expect(page.getByText(takeText)).toHaveCount(0);
    await expect(page.getByText(answerText)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /CI failed on run 7\./ }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: `Took ${rollout.title}` }),
    ).toBeVisible();
    await expect(page.getByText("1 events")).toHaveCount(0);

    await answer.getByRole("button", { name: answered.title }).click();
    await expect(
      page.getByRole("region", { name: `Asked ${answered.title}` }),
    ).toBeInViewport();
  });

  test("a message asks before it drops picks on a question card, and Send sends them", async ({
    dashboard,
    page,
  }) => {
    const actions = await mockInboxItems(page, { open: [migration] });
    const messages: { answersBefore: number; message: string }[] = [];
    const path = `**/api/threads/${encodeURIComponent(threadId)}`;
    await page.route(`${path}/messages`, async (route) => {
      messages.push({
        answersBefore: actions.length,
        message: route.request().postDataJSON().message,
      });
      await route.fulfill({
        json: {
          threadId,
          messageId: "reply",
          status: "accepted",
        },
      });
    });
    await page.route(`${path}*`, async (route) => {
      const detail = await mockThreadDetail(route);
      const last = detail.events.at(-1)!;
      await route.fulfill({
        json: {
          ...detail,
          events: [
            ...detail.events,
            {
              createdAt: last.createdAt,
              data: {
                calls: [
                  {
                    name: "askUserQuestion",
                    output: { item: { id: migration.id } },
                    status: "completed",
                    toolCallId: "add-migration",
                  },
                ],
                type: "tool_calls",
              },
              seq: last.seq + 1,
            },
          ],
          isParticipant: true,
        },
      });
    });

    await page.setViewportSize(desktop);
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(threadId)}`,
    );
    const card = page.getByRole("region", { name: `Asked ${migration.title}` });
    await expect(card).toBeInViewport({ ratio: 1 });
    const approve = card.getByRole("radio", { name: "Approve" });
    await approve.click();
    await expect(card.getByText("1 of 2 answered")).toBeVisible();
    await approve.click();
    await expect(approve).not.toBeChecked();
    await expect(card.getByText("0 of 2 answered")).toBeVisible();
    await approve.click();
    await expect(card.getByText("1 of 2 answered")).toBeVisible();
    const composer = page.getByLabel("Continue this thread");

    await composer.fill("Friday works.");
    await composer.press("Enter");
    const confirm = page.getByRole("alertdialog", {
      name: "Send without your answers?",
    });
    await expect(confirm).toContainText(migration.title);
    await expectQuestionsPillHidden(page);
    await screenshot(page, "conversation-unsent-answers", { view: "desktop" });
    await confirm.getByRole("button", { name: "Go back" }).click();
    await expect(confirm).toBeHidden();
    await expect(composer).toHaveText("Friday works.", { useInnerText: true });
    await expect(approve).toBeChecked();
    expect(messages).toEqual([]);
    expect(actions).toEqual([]);

    await card.getByRole("button", { name: "Send", exact: true }).click();
    await expect
      .poll(() => actions)
      .toEqual([
        {
          body: {
            action: "submit",
            answer: { values: { decision: ["Approve"] } },
          },
          id: migration.id,
        },
      ]);
    await composer.press("Enter");
    await expect
      .poll(() => messages)
      .toEqual([{ answersBefore: 1, message: "Friday works." }]);
    await expect(confirm).toHaveCount(0);
  });
});
